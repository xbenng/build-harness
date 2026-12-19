// The task board and paired machines (docs/dev/remote-machines.md, "Choosing a machine"): which computer a dispatched chat runs on.
// chat: the ChatManager (chat.machineProjects, chat.newMachineFor, chat.paired; all absent when remote machines are off).
const clip = (s, n) => { s = String(s ?? ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

// the paired machines' projects as board catalog rows: their chats become the profile the machine is signed in to
export function machineCatalog(chat, defaultAccount) {
	const mp = chat.machineProjects; if (!mp) return [];
	const prof = new Map(mp.machines().map((m) => [m.id, m.profile]));
	return mp.list().map((p) => ({ name: p.name, path: p.path, about: '', aliases: [], account: prof.get(p.machine) || defaultAccount, auto: true, merge: true, ship: false, hide: false, machine: p.machine, machineName: p.machineName, ...(p.offline ? { offline: true } : {}) }));
}
// the dispatcher prompt's Machines line ('' when none is online)
export function machinesLine(chat) {
	const names = (chat.machineProjects?.machines() || []).filter((m) => m.online).map((m) => m.name);
	return names.length ? `Machines: this computer (where build runs; projects with no "machine"), ${names.join(', ')}.\n` : '';
}
// a machine asked for with a thought (the concierge's dispatch): { machine, machineSet } to pin on the card, or {} for none / "default"
export function askedMachine(chat, machine) {
	if (machine === undefined || machine === null || machine === '' || /^default$/i.test(String(machine).trim())) return {};
	const m = chat.machineProjects?.resolve(String(machine));
	if (m === undefined) throw Object.assign(new Error(`unknown machine "${clip(machine, 40)}" (one of: this computer${(chat.machineProjects?.machines() || []).map((x) => ', ' + x.name).join('')})`), { status: 400 });
	return { machine: m ? m.id : 'local', machineSet: true };
}
// the dispatcher's answer j → { proj (a prompt project row or null), pm: 'local' | machine id | null (nothing points anywhere) }
export function pickedMachine(chat, j, projects, cat) {
	const jm = typeof j.machine === 'string' ? j.machine : null, named = jm ? chat.machineProjects?.resolve(jm) : undefined; // a machine, null = this computer, undefined = none or unknown
	const proj = projects.find((p) => p.path === j.project && (named === undefined || (p.machine || null) === (named ? named.name : null))) || projects.find((p) => p.path === j.project) || null;
	const pm = proj ? cat.find((p) => p.path === proj.path && (p.machineName || null) === (proj.machine || null))?.machine || 'local' : named === undefined ? null : named ? named.id : 'local';
	return { proj, pm };
}
// settles p.machine on a sorted proposal: a machine asked for wins (a project elsewhere then does not fit); nothing chosen = the
// profile's default machine; on a machine with no project, its home (no default folder per machine yet)
export async function settleMachine(chat, c, p) {
	if (c.machineSet) { p.machine = c.machine; if (p.project && (p.projectMachine || 'local') !== c.machine) { p.project = null; p.projectMachine = null; } }
	if (!p.machine) p.machine = (await chat.newMachineFor?.(p.account)) || 'local';
	if (p.machine === 'local') return;
	p.machineName = chat.machineProjects?.machines().find((m) => m.id === p.machine)?.name || p.machine;
	if (!p.project) p.project = (await chat.machineProjects?.home(p.machine)) || null;
	if (!p.project) { p.machine = 'local'; delete p.machineName; }
}
// before a new chat on a machine: it is still paired and the folder is there (throws with a message for the card otherwise)
export async function checkOnMachine(chat, p, cwd) {
	const m = chat.paired?.get(p.machine);
	if (!m) throw Object.assign(new Error(`the machine ${p.machineName || p.machine} is not paired any more`), { status: 409 });
	await m.checkCwd(cwd);
}
