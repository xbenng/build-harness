// App Settings → Machines (docs/dev/remote-machines.md): the computers build can run chats on through build-agent, each with its state,
// its Claude sign-in and New chat / Sign in / Remove; Add a machine shows the one command to run on the new machine and waits for it to
// pair. signIn(m) is also what a remote chat's "Claude was signed out" card opens (js/signin.js). settings.js imports
// this module for every server: without a relay the section is only VS Code on this server (issue #49); nothing here runs at load.
import { h, api, ago, toast, fail, goHash } from '/js/core.js';
import { askConfirm } from '/js/confirm.js';

const PLATFORM = { linux: 'Linux', darwin: 'macOS', win32: 'Windows' };
export const platformName = (p) => { const [os, arch] = String(p || '').split('-'); return [PLATFORM[os] || os, arch].filter(Boolean).join(' '); };
// a state in words and a dot, never colour alone (design rules)
const stateOf = (m) => h('span', { class: `mach-state ${m.online ? 'on' : 'off'}` }, h('span', { class: 'mach-dot', 'aria-hidden': 'true' }), m.online ? 'online' : 'offline');

async function copy(text) {
	try { await navigator.clipboard.writeText(text); toast('Copied.'); } catch { toast('Select the text and copy it.'); }
}

const MAC_NODE = '~/.local/share/build-agent/node/bin/node'; // the agent's own Node (agent/install.sh)
// S: the page state (app.js; a module, so not a global): the profiles for "Machine for new chats"
export function initMachines({ openSheet, closeSheet, S = { accounts: [], defaultAccount: '' } }) {
	// the section in App Settings; st = GET /api/machines, again() repaints the whole sheet
	function machinesBox(st, again) {
		const remove = async (m) => {
			if (!(await askConfirm({ title: `Remove “${m.name}”?`, body: 'build stops trusting it at once and the relay refuses it. Its chats stay on that computer; to use it again, pair it again.', ok: 'Remove', danger: true }))) return;
			try { await api('DELETE', `/api/machines/${m.id}`); toast(`“${m.name}” removed.`); again(); } catch (e) { fail(e); }
		};
		// a new name, kept by build only: no pairing again, its chats keep their machine (issue #43)
		const rename = (m) => {
			const field = h('input', { class: 'field', type: 'text', value: m.name, maxlength: 64, 'aria-label': `New name for ${m.name}` });
			const go = h('button', { class: 'btn go', type: 'button' }, 'Rename');
			const save = async () => { go.disabled = true; try { await api('POST', `/api/machines/${m.id}/rename`, { name: field.value }); closeSheet(); toast(`Renamed to “${field.value.trim()}”.`); again(); } catch (e) { go.disabled = false; fail(e); } };
			go.addEventListener('click', save); field.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
			openSheet(h('div', null, h('h2', null, `Rename “${m.name}”`), h('div', { class: 'sub mb-3' }, 'What build calls this computer. Up to 64 letters, digits, spaces and . _ ( ) -. Nothing changes on the machine itself.'), field, h('div', { class: 'row' }, go)));
			setTimeout(() => field.select(), 50);
		};
		// its Claude sign-in, asked of the machine after the row is drawn (a `claude auth status` there)
		// Claude Code there older than this build expects (issue #42): said under the sign-in, with `claude update` run there on a tap
		const updateClaude = async (m, btn) => {
			btn.disabled = true; btn.textContent = 'Updating\u2026';
			try { const r = await api('POST', `/api/machines/${m.id}/claude/update`); if (r.ok && r.claude?.state !== 'older') toast(`Claude Code on ${m.name} is now ${r.claude?.have || 'updated'}.`); else fail(new Error(`Claude Code on ${m.name} did not update${r.out ? `: ${r.out.split('\n').pop()}` : '.'}`)); again(); }
			catch (e) { btn.disabled = false; btn.textContent = 'Update Claude Code'; fail(e); }
		};
		const ccLine = (m, c) => (c?.state === 'older' ? h('span', { class: 'mach-cc bad' }, c.text, ' ', h('button', { class: 'pill-btn', type: 'button', 'aria-label': `Update Claude Code on ${m.name}`, onclick: (e) => updateClaude(m, e.currentTarget) }, 'Update Claude Code')) : null);
		// build's other profiles: each may sign in on its own Claude folder there, so its chats there stay its own (issue #41)
		const folderLine = (m, f) => h('span', { class: `mach-folder${f.loggedIn && !f.mine ? ' bad' : ''}` }, `${f.name} profile: `,
			f.none ? 'uses this machine\u2019s sign-in. ' : f.loggedIn ? `its own sign-in, as ${f.email || 'an account'}${f.mine ? '. ' : ', which is not that profile\u2019s account. '}` : 'its own folder, signed out. ',
			h('button', { class: 'pill-btn', type: 'button', disabled: !m.online || undefined, 'aria-label': `Sign the ${f.name} profile in on ${m.name}`, onclick: () => signIn(m, f.name) }, f.none ? 'Give it its own sign-in' : 'Sign in again'));
		const loginLine = (m) => {
			const el = h('span', { class: 'mach-login' }, m.online ? 'Claude: checking\u2026' : ''), cc = h('span', { class: 'mach-ccbox' }), pf = h('span', { class: 'mach-profiles' });
			// which of build's profiles that account is: its chats share that profile's usage limits, spare logins and fallback model
			const prof = (st) => (!st.loggedIn || !st.email ? '' : st.profile ? ` · ${st.profile} profile` : ' · not one of build\u2019s profiles: its limits are tracked on their own, with no spare logins');
			if (m.online) api('GET', `/api/machines/${m.id}/login`).then((st) => { el.textContent = (!st.known ? 'Claude: could not tell' : st.loggedIn ? `Claude: signed in${st.email ? ` as ${st.email}` : ''}` : 'Claude: signed out') + prof(st) + (st.claude?.have ? ` \u00b7 Claude Code ${st.claude.have}` : ''); if (st.known && (!st.loggedIn || (st.email && !st.profile))) el.classList.add('bad'); cc.replaceChildren(...[ccLine(m, st.claude)].filter(Boolean)); pf.replaceChildren(...(st.folders || []).map((f) => folderLine(m, f))); }, () => { el.textContent = ''; });
			return [el, cc, pf];
		};
		// macOS permissions (agent/install.sh says the same): a prompt nobody answers holds whatever asked
		const macHint = () => h('details', { class: 'mach-mac' }, h('summary', null, 'Mac permissions'),
			h('p', null, 'macOS asks on the Mac’s own screen before build may open Desktop, Documents, Downloads, iCloud Drive or a network volume, and the request waits until someone answers. “Don’t Allow” keeps them closed and answers at once.'),
			h('p', null, 'To let chats there use them: System Settings → Privacy & Security → Full Disk Access → + → ⌘⇧G → ', h('code', null, MAC_NODE), ', then run ', h('code', null, 'launchctl kickstart -k gui/$(id -u)/dev.build.agent'), '. It lets the agent and every chat on that Mac read all files, Mail and Messages included.'),
			h('p', null, 'For its desktop: allow Screen Recording and Accessibility for the same program, and turn on Screen Sharing for a smooth live view.'));
		const row = (m) => h('div', { class: 'kv' },
			h('span', { class: 'ol' }, h('b', null, m.name, ' ', stateOf(m)),
				h('span', null, [platformName(m.platform), `paired ${ago(Date.parse(m.paired))}`, `key ${m.fingerprint}`].filter(Boolean).join(' · ')), loginLine(m),
				m.listCut ? h('span', { class: 'mach-agent' }, `The chat list shows its newest ${m.listCut.shown} of ${m.listCut.total} chats (MACHINE_LIST_MAX).`) : null, // issue #47
				m.agent ? h('span', { class: `mach-agent${['current', 'updating', 'busy'].includes(m.agent.state) ? '' : ' bad'}` }, m.agent.text) : null), // which agent it runs, and an update waiting for its chats (issue #43)
			h('button', { class: 'pill-btn', type: 'button', disabled: !m.online || undefined, 'aria-label': `Sign ${m.name} in to Claude`, title: m.online ? `Sign Claude Code in on ${m.name}` : `${m.name} is offline`, onclick: () => signIn(m) }, 'Sign in'),
			m.online ? h('a', { class: 'pill-btn', href: '/#/view?p=' + encodeURIComponent(`${m.id}:~/`), 'data-route': '#/view?p=' + encodeURIComponent(`${m.id}:~/`), 'aria-label': `Files on ${m.name}`, title: `Browse the files on ${m.name} (read-only)` }, 'Files') // the viewer's own click handler opens it (js/viewer.js)
				: h('button', { class: 'pill-btn', type: 'button', disabled: true, 'aria-label': `Files on ${m.name}`, title: `${m.name} is offline` }, 'Files'),
			h('button', { class: 'pill-btn', type: 'button', 'aria-label': `VS Code on ${m.name}`, title: `How folders on ${m.name} open in VS Code, and its tunnel`, onclick: () => import('/js/machine-code.js').then((c) => c.codeSheet(m, { openSheet }), fail) }, 'VS Code'),
			h('button', { class: 'pill-btn', type: 'button', disabled: !m.online || undefined, 'aria-label': `New chat on ${m.name}`, title: m.online ? `Start a chat on ${m.name}` : `${m.name} is offline`, onclick: () => newChat(m) }, 'New chat'),
			h('button', { class: 'pill-btn', type: 'button', 'aria-label': `Rename ${m.name}`, onclick: () => rename(m) }, 'Rename'),
			h('button', { class: 'pill-btn', type: 'button', 'aria-label': `Remove ${m.name}`, onclick: () => remove(m) }, 'Remove'));
		// build's own computer (issue #49): its VS Code tunnel, which the page's Open in VS Code uses; shown with or without a relay
		const here = h('button', { class: 'btn', type: 'button', onclick: () => import('/js/machine-code.js').then((c) => c.codeSheet({ id: 'local', name: 'this server' }, { openSheet }), fail) }, 'VS Code on this server');
		if (!st.enabled && !st.machines.length) return h('div', { id: 'machines-box' }, h('h3', null, 'VS Code on this server'), h('div', { class: 'sub mb-3' }, 'Open folders from build in VS Code on your own computer, through a VS Code tunnel on this server. Other computers to run chats on need a relay (MESH_RELAY).'), h('div', { class: 'row' }, here));
		return h('div', { id: 'machines-box' }, h('h3', null, 'Machines'),
			h('div', { class: 'sub mb-3' }, 'Other computers build can run chats on, through build-agent and your relay. A chat there uses that computer’s files, tools and Claude login; build only shows it.'),
			!st.connected ? h('div', { class: 'sub mb-3 mach-warn', role: 'status' }, `Not connected to the relay ${st.relay}${st.error ? ` (${st.error})` : ''}. If it is new, add this server to it: `,
				h('code', { class: 'mach-cmd' }, st.addOwner), ' ', h('button', { class: 'btn sm', type: 'button', onclick: () => copy(st.addOwner) }, 'Copy')) : null,
			st.machines.length ? st.machines.map(row) : h('div', { class: 'sub' }, 'No machines yet.'), st.machines.some((m) => /^darwin/.test(m.platform || '')) ? macHint() : null,
			h('div', { class: 'row gap-2 mt-1' }, h('button', { class: 'btn go', type: 'button', disabled: !st.connected || undefined, onclick: () => pairSheet(st, again) }, 'Add a machine'), here),
			st.machines.length ? newMachinePref(st) : null,
			h('div', { class: 'sub mt-2' }, `This server’s key: ${st.fingerprint}. A machine shows it when it pairs: they should match.`));
	}

	// the machine each profile's new chats start on (prefs newMachines; lib/machine-projects.mjs): New chat, the board and voice use it
	// when nothing else points to a machine (the concierge prefers the project's machine, then that of similar chats)
	function newMachinePref(st) {
		const box = h('div', { class: 'mt-3', id: 'mach-default' }, h('h3', null, 'Machine for new chats'), h('div', { class: 'sub' }, 'Checking\u2026'));
		const accts = S.accounts.length ? S.accounts : [S.defaultAccount || 'personal'];
		const draw = (nm) => box.replaceChildren(h('h3', null, 'Machine for new chats'),
			...accts.map((a) => h('div', { class: 'row gap-2 mt-2', role: 'radiogroup', 'aria-label': accts.length > 1 ? `Machine for new ${a} chats` : 'Machine for new chats' },
				accts.length > 1 ? h('b', null, a) : null,
				[{ id: 'local', name: 'This computer' }, ...st.machines].map((m) => h('button', { class: 'chip-f' + ((nm[a] || 'local') === m.id ? ' on' : ''), type: 'button', role: 'radio', 'aria-checked': String((nm[a] || 'local') === m.id),
					onclick: () => api('PUT', '/api/prefs', { newMachine: { account: a, machine: m.id } }).then(() => { nm[a] = m.id; draw(nm); toast(`New ${accts.length > 1 ? a + ' ' : ''}chats start on ${m.name}.`); }, fail) }, m.name)))),
			h('div', { class: 'sub mt-2' }, 'Where New chat starts, and where the concierge and voice start work when neither the project nor similar chats point to a machine.'));
		api('GET', '/api/projects').then((r) => draw(r.newMachines || {}), () => draw({}));
		return box;
	}

	// Sign a machine in to Claude: the same two steps as signing this server in (js/signin.js), with `claude auth login` running on the
	// machine (lib/remote-machine.mjs login()). m: { id, name }; profile: that build profile's own Claude folder there (issue #41)
	function signIn(m, profile) {
		const box = h('div', { id: 'mach-signin' }), who = profile ? { profile } : {};
		openSheet(h('div', null, h('h2', null, profile ? `Sign in the ${profile} profile on ${m.name}` : `Sign in to Claude on ${m.name}`), box));
		const open = () => box.isConnected && !box.closest('[hidden]');
		const show = (...kids) => box.replaceChildren(h('div', null, kids));
		const bad = (text) => (text ? h('div', { class: 'note bad ta-l' }, text) : null);
		const begin = async (problem) => {
			show(bad(problem), h('div', { class: 'sub' }, `Getting a sign-in link from ${m.name}\u2026`));
			let url; try { url = (await api('POST', `/api/machines/${m.id}/login/start`, who)).url; } catch (e) { if (open()) show(bad(e.message), h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', onclick: () => begin() }, 'Try again'))); return; }
			if (!open()) { api('POST', `/api/machines/${m.id}/login/cancel`, who).catch(() => {}); return; }
			const code = h('input', { class: 'field', type: 'text', placeholder: 'Paste the code here', autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false', 'aria-label': 'Code from the sign-in page' });
			const go = h('button', { class: 'btn go', type: 'button', disabled: true }, 'Finish signing in');
			code.addEventListener('input', () => { go.disabled = !code.value.trim(); });
			go.addEventListener('click', async () => {
				go.disabled = true; code.disabled = true; go.textContent = 'Signing in\u2026';
				try { const st = await api('POST', `/api/machines/${m.id}/login/code`, { ...who, code: code.value }); if (open()) closeSheet(); toast(profile ? `The ${profile} profile is signed in on ${m.name}${st.email ? ` as ${st.email}` : ''}. Its new chats there run on that login.` : `${m.name} is signed in${st.email ? ` as ${st.email}` : ''}. Send your message again.`); }
				catch (e) { if (open()) begin(e.message); else fail(e); } // a refused code ends that attempt: start over with a new link
			});
			show(bad(problem),
				h('div', { class: 'sub signin-step' }, h('b', null, '1. '), 'Open Claude\'s sign-in page and approve. It ends on a code.'),
				h('div', { class: 'row' }, h('a', { class: 'btn go', href: url, target: '_blank', rel: 'noopener noreferrer' }, 'Open the sign-in page'), h('button', { class: 'btn', type: 'button', onclick: () => copy(url) }, 'Copy link')),
				h('div', { class: 'sub signin-step' }, h('b', null, '2. '), 'Copy the code, come back here and paste it.'),
				code, h('div', { class: 'row' }, go),
				h('div', { class: 'sub mt-3' }, profile ? `This signs in a separate Claude folder on ${m.name} for the ${profile} profile: sign in with that profile\u2019s account, and its chats there stay ${profile}\u2019s, with its usage limits and spare logins. The machine\u2019s own sign-in is not changed. The link works for 10 minutes.` : `This signs in Claude Code on ${m.name}, for every chat there and in its terminal. The login is stored on ${m.name}; build only passes the link and the code. The link works for 10 minutes.`));
		};
		begin();
	}

	// New chat on a machine: its own folder path, checked there
	function newChat(m) {
		const inp = h('input', { class: 'field', type: 'text', placeholder: m.platform?.startsWith('win32') ? 'C:\\Users\\you\\project' : '/home/you/project', 'aria-label': `Folder on ${m.name}`, autocomplete: 'off', spellcheck: 'false' });
		const go = async () => {
			try { const r = await api('POST', '/api/sessions', { machine: m.id, cwd: inp.value.trim() }); closeSheet(); goHash('#/s/' + r.id); } catch (e) { fail(e); }
		};
		inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
		openSheet(h('div', null, h('h2', null, `New chat on ${m.name}`),
			h('div', { class: 'sub mb-3' }, 'The folder on that computer the chat works in. It must exist there.'), inp,
			h('div', { class: 'row mt-3 gap-2' }, h('button', { class: 'btn go', type: 'button', onclick: go }, 'Start'), h('button', { class: 'btn', type: 'button', onclick: closeSheet }, 'Cancel'))));
		inp.focus();
	}

	// Add a machine: its name first, then the one-line install commands (or the pair command) with a one-time key, then the wait for it.
	// "Pair as" (issue #38, only with machines paired): a new machine, or one already paired again after a reinstall: same id, new key
	function pairSheet(st, again) {
		const NAME = /^[A-Za-z0-9][A-Za-z0-9 ._()-]{0,63}$/; // as lib/machines.mjs MACHINE_NAME
		const inp = h('input', { class: 'field', type: 'text', placeholder: 'e.g. Lab PC', maxlength: '64', 'aria-label': 'Name for the new machine', autocomplete: 'off', spellcheck: 'false' });
		const go = h('button', { class: 'btn go', type: 'button', disabled: true }, 'Get the install command');
		const hint = h('div', { class: 'sub mt-2' });
		const ok = () => NAME.test(inp.value.trim());
		inp.addEventListener('input', () => { go.disabled = !ok(); hint.textContent = inp.value.trim() && !ok() ? 'Letters, digits, spaces and . _ ( ) - only, up to 64.' : ''; });
		const as = h('select', { class: 'field mb-2', 'aria-label': 'Pair as' }, h('option', { value: '' }, 'A new machine'), ...st.machines.map((m) => h('option', { value: m.id }, `${m.name} again (reinstalled)`)));
		const asNote = h('div', { class: 'sub mb-3' });
		as.addEventListener('change', () => {
			const m = st.machines.find((x) => x.id === as.value);
			asNote.textContent = m ? `For a reinstall of build-agent there: it keeps the id of “${m.name}”, so its chats, jobs and projects stay with it. It gets a new key: the agent installed there before stops working.${m.online ? ` “${m.name}” is online now; pairing again disconnects it.` : ''}` : '';
			if (m) inp.value = m.name; inp.dispatchEvent(new Event('input'));
		});
		const next = async () => {
			if (!ok()) return;
			go.disabled = true;
			let p; try { p = await api('POST', '/api/machines/pair', { name: inp.value.trim(), ...(as.value ? { replace: as.value } : {}) }); } catch (e) { go.disabled = false; fail(e); return; }
			showPair(st, again, p);
		};
		go.addEventListener('click', next);
		inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); next(); } });
		openSheet(h('div', { id: 'mach-pair-sheet' }, h('h2', null, 'Add a machine'),
			...(st.machines.length ? [h('div', { class: 'sub mb-2' }, 'Pair as'), as, asNote] : []),
			h('div', { class: 'sub mb-3' }, 'What should build call it? It shows on the machine’s chats.'), inp, hint,
			h('div', { class: 'row mt-3 gap-2' }, go, h('button', { class: 'btn', type: 'button', onclick: closeSheet }, 'Cancel'))));
		inp.focus();
	}

	function showPair(st, again, p) {
		const known = new Map(st.machines.map((m) => [m.id, m.paired])); // a machine paired again keeps its id: its pairing time changes
		const left = h('span'), status = h('div', { class: 'sub mt-2', role: 'status', 'aria-live': 'polite' });
		const until = Date.parse(p.expires), c = p.commands || { pair: p.command };
		const block = (title, note, cmd) => [
			h('h3', { class: 'mt-3' }, title), note ? h('div', { class: 'sub mb-2' }, note) : null,
			h('pre', { class: 'mach-cmd', 'aria-label': `Command: ${title}` }, cmd),
			h('div', { class: 'row gap-2' }, h('button', { class: 'btn sm', type: 'button', onclick: () => copy(cmd) }, 'Copy'))];
		const blocks = c.unix
			? [h('div', { class: 'sub' }, `Run one of these on the computer to add, as the user whose Claude Code and files the chats should use. It downloads build-agent, pairs it as “${p.name}” and starts it at every login. Claude Code must be installed and signed in there.`),
				...block('Linux or macOS', 'In a terminal. Needs Node 24.7 or newer.', c.unix),
				...block('Windows', 'In PowerShell (not as administrator). Installs Node with winget first if it is missing.', c.windows),
				h('details', { class: 'mt-3' }, h('summary', null, 'build-agent already installed there'), ...block('Pair only', null, c.pair))]
			: [h('div', { class: 'sub' }, 'On the computer to add, install build-agent, then run this there. (This server does not have the agent\u2019s files for a one-line install: its image or checkout lacks agent/.)'),
				...block('Pair', null, c.pair)];
		const node = h('div', { id: 'mach-pair-sheet' }, h('h2', null, p.replace ? `Pair “${p.name}” again` : `Add “${p.name || 'a machine'}”`), ...blocks,
			h('div', { class: 'sub mt-3' }, 'The key works once. ', left),
			status,
			h('div', { class: 'sub mt-3' }, `The machine prints this server’s key when it pairs: ${st.fingerprint}. If it shows another, stop: something between them is not your relay.`),
			h('div', { class: 'row mt-3' }, h('button', { class: 'btn', type: 'button', onclick: () => { closeSheet(); again(); } }, 'Done')));
		openSheet(node);
		const open = () => node.isConnected && !node.closest('[hidden]');
		let paired = null; // its id, once it has paired: then wait for it to come online
		const tick = async () => {
			if (!open()) return;
			const ms = until - Date.now();
			if (!paired) left.textContent = ms > 0 ? `It runs out in ${Math.ceil(ms / 60000)} min.` : 'It ran out: close this and add the machine again for a new one.';
			if ((paired || ms > 0) && !document.hidden) {
				try {
					const r = await api('GET', '/api/machines'), m = paired ? r.machines.find((x) => x.id === paired) : r.machines.find((x) => !known.has(x.id) || (x.id === p.replace && x.paired !== known.get(x.id)));
					if (m && !paired) { paired = m.id; left.textContent = ''; toast(`Paired “${m.name}”.`); }
					if (m) status.textContent = m.online ? `“${m.name}” is paired and online.` : `Paired “${m.name}”. It shows as online once build-agent is running there.`;
					if (m?.online) return;
				} catch { /* the next tick tries again */ }
			}
			if (paired || ms > -60_000) setTimeout(tick, 2000);
		};
		tick();
	}
	return { machinesBox, signIn };
}
