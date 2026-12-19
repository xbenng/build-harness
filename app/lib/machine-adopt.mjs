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
