// New chat on a paired machine (docs/dev/remote-machines.md, "Choosing a machine"): the rows chat-sheets.js's New chat list shows when
// paired machines exist: the "On <machine>" row, the list of machines, a machine's own folders and path completion on it. GET
// /api/projects gives `machines`, `machineProjects` (each with `machine`) and `newMachines` (each profile's default machine). Nothing
// here runs at load.
import { api } from '/js/core.js';
import { looksLikePath } from '/js/folder-pick.js';

export const machineLabel = (machines, id) => (!id || id === 'local' ? 'this computer' : machines.find((m) => m.id === id)?.name || id);
// the row at the end of the folder list that changes the machine
export const onRow = (machines, id) => ({ name: `On ${machineLabel(machines, id)}`, desc: 'change the computer the chat runs on', pickMachine: true });
// the machine list: this computer, then each paired machine with its state and the profile its Claude account is
export function machineItems(machines, current, def) {
	const tag = (id) => [id === def ? 'default' : '', id === current ? 'chosen' : ''].filter(Boolean).join(' · ');
	return [{ name: 'This computer', desc: ['where build runs', tag('local')].filter(Boolean).join(' · '), value: 'local' },
		...machines.map((m) => ({ name: m.name, desc: [m.online ? 'online' : 'offline', m.profile ? `${m.profile} account` : m.email ? `signed in as ${m.email}` : '', tag(m.id)].filter(Boolean).join(' · '), value: m.id }))];
}
// a machine's folders for the New chat list: Home first, then those with recent chats there (newest first), then the rest
export function machineFolders(machineProjects, id, sessions) {
	const recent = new Map(); for (const s of sessions) if (s.machine === id && !recent.has(s.cwd)) recent.set(s.cwd, s.last || 0);
	const rows = machineProjects.filter((p) => p.machine === id);
	const home = rows.find((p) => p.name === 'Home');
	const rest = rows.filter((p) => p !== home).sort((a, b) => (recent.get(b.path) || 0) - (recent.get(a.path) || 0));
	return (home ? [home, ...rest] : rest).map((p) => ({ ...p, desc: `${p.hint}${p.offline ? ' · offline' : ''}` }));
}
// typed paths complete on the machine (its own ~ and drive letters)
export const machineComplete = (id) => ({ test: (t) => looksLikePath(t) || /^[A-Za-z]:[\\/]/.test(t), fetch: async (text) => {
	const r = await api('GET', `/api/machines/${encodeURIComponent(id)}/folders?q=${encodeURIComponent(text)}`);
	return r.map((it) => ({ name: it.hint, desc: 'folder', path: it.path, fill: it.hint + (it.path.includes('\\') ? '\\' : '/') }));
} });
