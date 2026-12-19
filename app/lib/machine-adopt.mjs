// A chat found on a paired machine (adopted: build did not start it) is listed with that machine, but build's store only got its
// folder when the chat was first touched (pinned, opened, sent to), never its machine. After a restart, a chat opened before its
// machine had reconnected then became a chat on build's own computer: an empty history, and "This chat's folder ... no longer
// exists" on every message (Thomas, 2026-12-19, the Network Migration chat on mac-mini-server). The listing now writes the machine
// into the store, and a View already made as local is pointed at the machine and reloads its history from there.
import { isRemote } from './machine.mjs';

export function adoptMachine(mgr, id, machine, v) {
	if (!isRemote(machine)) return;
	mgr.store.upsertSession(id, { machine });
	if (v && !isRemote(v.machine)) {
		v.machine = machine; v.historyMissing = true; // lib/chat.mjs view(): reloaded from the machine once it is online
		console.log(`[machines] ${id.slice(0, 8)} is on ${machine}: no longer treated as a chat on this computer`);
	}
}

// Every write of a chat's store entry (a pin, a section, a mark, a message...) keeps the paired machine the chat is on, so an entry made
// between two listings is never without it: the store asks here when the entry has none. A chat with no View yet is looked up in the
// last list. (2026-12-19: a chat was adopted without its machine, and that machine stayed offline, so no listing could add it.)
export function keepMachine(mgr) {
	mgr.store.machineFor = (id) => {
		const v = mgr.views.get(id), m = v ? v.machine : mgr.listCache?.list?.find((s) => s.sessionId === id)?.machine;
		return isRemote(m) ? m : null;
	};
}
// A chat found on a paired machine, touched here but never written to from build: while its machine is away no list has it, which is
// not "created, never spoken to" (ChatManager.list hides those, and deletes them after a day).
export const foundAway = (meta) => meta.origin !== 'build' && isRemote(meta.machine);
