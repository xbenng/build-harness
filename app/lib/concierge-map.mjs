// "Where things are" for the concierge (docs/dev/remote-machines.md, "Choosing a machine"): which computers build can run chats on,
// which account each is signed in to, where each profile's new chats start, and each machine's projects with the account their recent
// chats used. The concierge has no other map and used to guess project and machine names (Thomas, 2026-12-19: it took a machine for
// a project, and fired two guesses at once). It rides on his messages as a hidden note, like the typed/spoken one, and only when it
// changed since this chat's claude process last got it: the system prompt stays the same, so the prompt cache and the process survive
// a machine coming or going.
import crypto from 'node:crypto';
import { ACCOUNTS } from './chat.mjs';

const PER_MACHINE = 25, ROWS = 300;

// chat: the ChatManager (chat.machineProjects, chat.newMachineFor, chat.list); returns the note's text
export async function whereText(chat) {
	const mp = chat.machineProjects, machines = mp?.machines() || [];
	const rows = await chat.list({ scope: 'main', limit: ROWS }).catch(() => []);
	const used = new Map(); // machine id ('local') -> Map(project name -> Set(account)), in order of last use
	for (const r of [...rows].sort((a, b) => (b.last || 0) - (a.last || 0))) {
		if (!r.project) continue;
		const m = r.machine || 'local', byName = used.get(m) || new Map(); used.set(m, byName);
		const accts = byName.get(r.project) || new Set(); byName.set(r.project, accts); if (r.account) accts.add(r.account);
	}
	const label = (id) => (id === 'local' ? 'this computer' : machines.find((x) => x.id === id)?.name || id);
	const listFor = (id, extra = []) => {
		const byName = used.get(id) || new Map(), names = [...byName.keys()];
		for (const n of extra) if (!byName.has(n)) names.push(n);
		const shown = names.slice(0, PER_MACHINE).map((n) => (byName.get(n)?.size ? `${n} [${[...byName.get(n)].join(', ')}]` : n));
		return shown.join(', ') + (names.length > PER_MACHINE ? `, … (${names.length - PER_MACHINE} more)` : '');
	};
	const acct = (m) => (m.profile ? `${m.profile} account` : m.email ? `signed in as ${m.email}, not one of build's profiles` : 'Claude account not known yet');
	const lines = [
		'Where things are in build right now (this note comes again whenever it changes). Use these exact names: a project with send/list_chats `project`, a computer with `machine`. A machine name is never a project.',
		`Machines: this computer (where build itself runs)${machines.map((m) => `; ${m.name} (${m.online ? 'online' : 'offline'}, ${acct(m)})`).join('')}.`,
	];
	if (machines.length && chat.newMachineFor) lines.push(`New chats start on: ${(await Promise.all(ACCOUNTS.map(async (a) => `${a.name} → ${label(await chat.newMachineFor(a.name))}`))).join('; ')}.`);
	lines.push('Projects by machine, most recently used first, with the accounts of their recent chats:');
	lines.push(`- this computer: ${listFor('local', ['Home', 'Scratch']) || 'Home, Scratch'}`);
	for (const m of machines) lines.push(`- ${m.name}: ${listFor(m.id, (mp?.list() || []).filter((p) => p.machine === m.id).map((p) => p.name)) || 'Home'}`);
	return lines.join('\n');
}

// for ChatManager.deliver: the note for this message, or '' (not the concierge, or nothing changed since its process last got it)
export function whereNote(chat) {
	return async (v, live) => {
		if (!live || !chat.store.session(v.id)?.concierge) return '';
		const text = await whereText(chat).catch(() => '');
		const h = crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);
		if (!text || live.whereHash === h) return '';
		live.whereHash = h;
		return `<system-reminder>${text}</system-reminder>`;
	};
}
