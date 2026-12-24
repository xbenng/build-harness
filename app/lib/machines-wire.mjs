// Remote machines, wired into the server (docs/dev/remote-machines.md). server.mjs calls wireMachines() once at boot; everything the
// feature adds to the server is set up here, so server.mjs carries only the call, the route rows and one more door in its gate.
//   - Machines (lib/machines.mjs): this server's identity, the paired machines, the relay connection. Off when MESH_RELAY is empty.
//   - chat.paired (lib/remote-machine.mjs): the paired machines as Machines, for chats whose view.machine names one.
//   - a control door that listens on nothing: each `ctl` stream a machine's agent opens (a chat's build-mcp.mjs connecting to the
//     agent's loopback port) is handed to it as a connection, and it runs the same handler as the Windows host door: Host check, then
//     the chat's own token (lib/ctl-tokens.mjs), `ctl: 'never'` routes refused.
import path from 'node:path';
import crypto from 'node:crypto';
import { machinesConfig } from './config.mjs';
import { MachineProjects, newMachineFor } from './machine-projects.mjs';
import { streamSocket } from './stream-socket.mjs';
import { AgentUpdater, agentDownload } from './agent-update.mjs';
import { whereNote } from './concierge-map.mjs';
import { Machines } from './machines.mjs';
import { RemoteMachines } from './remote-machine.mjs';
import { tagCache } from './machine-cache.mjs';
import { MachineCode } from './machine-code.mjs';
import { MachineTools } from './machine-tools.mjs';
import { openDoor } from './ctl-tokens.mjs';

// A mux stream as the socket an http.Server expects
export { streamSocket }; // lib/stream-socket.mjs

export function wireMachines({ DATA, chat, inAccount, handle, http, who, env, profiles, prefs = async () => ({}) }) { // env: tests only (unset = lib/config.mjs reads the real one)
	const cfg = machinesConfig(env, DATA);
	if (!cfg.relay) return { machines: null, door: { gate: () => null }, ready: Promise.resolve() };
	const machines = new Machines({ relay: cfg.relay, dir: cfg.dir, download: () => agentDownload() });
	const door = openDoor(handle, { on: true }, { http, who });
	door.who = { ...who, ip: 'machine' };
	const remotes = chat.paired = new RemoteMachines({ machines, cacheRoot: path.join(cfg.dir, 'cache'), inAccount, profiles }); // profiles(): [{ name, email }], to match machines' accounts
	machines.onMux = (mux, id) => { mux.onStream('ctl', (s) => door.server.emit('connection', streamSocket(s))); remotes.get(id)?.onLink(mux); if (updater) setTimeout(() => void updater.onLink(id), 2000); }; // after the link settles: its agent onto this server's code (lib/agent-update.mjs)
	const updater = cfg.autoUpdate ? (chat.agentUpdater = new AgentUpdater({ remotes: () => remotes })) : null;
	machines.on('presence', ({ id, online } = {}) => { chat.listCache = chat.listing = null; chat.pingFeed?.(); /* the pages refetch at once: not the list from before the change */ if (online) reloadMissing(chat, id); });
	// each machine's projects (New chat, concierge, board, voice) and the machine a profile's new chats start on (prefs.newMachines)
	const projects = chat.machineProjects = new MachineProjects({ remotes: () => remotes, machines: () => machines, dir: path.join(cfg.dir, 'cache') }); // projects kept per machine for after a restart (lib/machine-kept.mjs)
	// a removed machine's copies go with it; the cache folder is tagged as one (CACHEDIR.TAG: borg --exclude-caches skips it), as all of it can be fetched again
	machines.on('removed', (id) => { void remotes.forget(id, [projects.forget(id)]).catch((e) => console.error('[machines] could not remove the copies of', id, e?.message || e)); });
	void tagCache(path.join(cfg.dir, 'cache'));
	chat.machineCode = new MachineCode({ dir: cfg.dir, remotes: () => remotes }); // Open in VS Code on a machine
	chat.machineTools = new MachineTools({ remotes: () => remotes, ids: () => projects.ids(), onChange: (account) => chat.feed?.send({ t: 'tools', account }) }); // its MCP servers, plugins and connectors
	chat.newMachineFor = async (account) => newMachineFor(await prefs(), account, () => projects.ids());
	chat.whereNote = whereNote(chat); // the concierge's map of machines and projects, on his messages when it changed
	const desks = chat.desktops; if (desks?.drivers?.machine) { desks.paired = () => remotes; desks.drivers.machine.loop(); machines.on('presence', () => void desks.drivers.machine.sync().catch(() => {})); } // machines' desktops (lib/machine-desk.mjs)
	const ready = machines.start().then(() => true, (e) => { console.error('[machines] could not start:', e.message); return false; })
		.then(async (ok) => {
			await projects.loadKept(); // then the projects build last saw
			// folders of machines no longer paired go, in the background; never when the machine list could not be read (it would look empty)
			if (ok && !machines.readOnly) void remotes.sweep(new Set(machines.machines.keys())).then((g) => { if (g.length) console.log(`[machines] removed the copies of ${g.length} machine(s) no longer paired`); }, () => {});
		});
	return { machines, door, ready };
}

// A chat on machine `id` opened while that machine was offline (build restarted before its agents reconnected) has an empty history
// (lib/chat.mjs loadHistory: v.historyMissing). Now that the machine is back: read again under a new epoch and end the pages' streams,
// as a rewind does, so they reconnect and redraw; a chat with a process running is left alone (it has not been read empty).
export function reloadMissing(chat, id) {
	for (const v of chat.views?.values?.() || []) {
		if (v.machine !== id || !v.historyMissing || v.live) continue;
		v.events = []; v.replayCards.clear(); v.partial = null; v.epoch = crypto.randomUUID().slice(0, 8); v.floor = 0; v.loaded = false; v.loading = null; v.historyMissing = false;
		for (const res of [...v.subs]) res.end();
	}
}
