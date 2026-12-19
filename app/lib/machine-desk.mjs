// Desktops on paired machines (docs/dev/remote-machines.md, "Desktops on machines"): the `machine` kind of lib/desktop-drivers.mjs,
// next to own, attach and tunnel. The machine's agent does the work (agent/desktop.mjs): its real screen is m-<machine id>, a virtual
// desktop it started (Linux) is m-<machine id>.<N>. Records come from the agents' desk.list (sync(), every SYNC_MS and when a machine
// comes or goes); screenshots and actions are desk.shot / desk.act calls. The live view is the same 0600 unix socket every desktop
// has (Desktops.sock): a small server there gives each viewer its own desk.vnc stream to the agent, so the page, share links and
// lib/wsbridge.mjs are unchanged. A desktop with no RFB source there (vnc: false) is shown by the page as screenshots instead.
import net from 'node:net';
import { promises as fs } from 'node:fs';
import { streamSocket } from './stream-socket.mjs';

const SYNC_MS = 15_000, IDLE_MS = 60_000;
const err = (status, message) => Object.assign(new Error(message), { status });
export const machineDeskId = (machineId, agentId) => `m-${machineId}${agentId && agentId !== 'screen' ? `.${agentId}` : ''}`;

// D: lib/desktop.mjs Desktops (recs, sock(), changed(), touch(), attachProcs, pubViewers); D.paired(): RemoteMachines (set by
// lib/machines-wire.mjs), absent when remote machines are off
export function machineDriver(D) {
	const machineOf = (r) => { const m = D.paired?.()?.get(r.machineId); if (!m?.online) throw err(503, `${r.machineName} is offline`); return m; };
	const servers = new Map(); // id -> net.Server on D.sock(id)
	const d = {
		shared: true, local: false,
		caps: (r) => ({ stop: r.virtual ? 'end' : false, resize: false, audio: false, upload: false, shell: false, thumb: true, link: true, vnc: Boolean(r.vnc) }),
		pub: (r) => ({ id: r.id, display: `${r.machineName} ${r.virtual ? `:${r.agentId}` : 'screen'}`, kind: 'machine', label: r.label || null, session: r.session || null, by: r.by || 'user', created: r.created, width: r.width || null, height: r.height || null, audio: false,
			vnc: Boolean(r.vnc), machine: { id: r.machineId, name: r.machineName, os: r.os || null, virtual: Boolean(r.virtual), hint: r.hint || '', rdp: Boolean(r.rdp) } }),
		alive: async (r) => Boolean(D.paired?.()?.get(r.machineId)?.online),
		refuseStop(r) { if (!r.virtual) throw err(400, `${r.machineName}'s screen is its real display: it is not build's to stop`); },
		// the live view: a unix socket here whose every connection is a desk.vnc stream to the agent
		async ensure(r) {
			if (!r.vnc) throw err(409, `${r.machineName} has no VNC server for this desktop: build shows it as screenshots`);
			r.lastSeen = Date.now();
			if (servers.get(r.id)?.listening) return;
			await fs.mkdir(D.dir, { recursive: true, mode: 0o700 }); await fs.rm(D.sock(r.id), { force: true });
			const srv = net.createServer(async (sock) => {
				try {
					const mux = await machineOf(r).mux(), s = mux.open('desk.vnc', { id: r.agentId }), up = streamSocket(s);
					sock.pipe(up); up.pipe(sock);
					const end = () => { sock.destroy(); up.destroy(); };
					sock.once('close', end); up.once('close', end); sock.once('error', end); up.once('error', end);
				} catch (e) { console.warn(`[desktop] ${r.id}: ${e.message}`); sock.destroy(); }
			});
			await new Promise((res, rej) => { srv.once('error', rej); srv.listen(D.sock(r.id), res); });
			await fs.chmod(D.sock(r.id), 0o600);
			servers.set(r.id, srv);
		},
		async kill(r) { const s = servers.get(r.id); servers.delete(r.id); if (s) await new Promise((res) => s.close(() => res())); await fs.rm(D.sock(r.id), { force: true }).catch(() => {}); },
		async gone(r) { if (r.virtual) await D.paired?.()?.get(r.machineId)?.call('desk.stop', { id: r.agentId }).catch(() => {}); },
		async idle(r, now) {
			if (D.pubViewers.get(r.id)) { r.lastSeen = now; return; }
			if (now - (r.lastSeen || 0) > IDLE_MS && servers.has(r.id)) await d.kill(r);
		},
		// for programs a chat starts there: only a virtual desktop has an X display of its own (on that machine)
		env(r) { if (!r.env) throw err(400, `${r.display || r.id} is ${r.machineName}'s real screen: programs started there appear on it; use desktop_act / desktop_screenshot`); return r.env; },
		async shot(r, { width = 0, png = false, quality = 5 } = {}) {
			const s = await machineOf(r).call('desk.shot', { id: r.agentId, width, png, quality }).catch((e) => { throw err(e.status || 409, e.message); }); // the machine's own reason (a locked screen), not a 500
			if (!width || width >= (s.width || 0)) { r.width = s.width; r.height = s.height; }
			return Buffer.from(s.data, 'base64');
		},
		async size(r) { if (!r.width) await d.shot(r, { width: 0 }); return { width: r.width, height: r.height }; },
		resize: () => { throw err(400, 'a machine desktop cannot be resized from here'); },
		audio: () => { throw err(404, 'no sound for a machine desktop'); },
		async act(r, actions, { shot = false, maxWidth = 0 } = {}) {
			D.touch(r.id, 'doing actions');
			const done = await machineOf(r).call('desk.act', { id: r.agentId, actions });
			if (shot) done.picture = await d.shot(r, { width: maxWidth || 0 });
			if (D.recs.get(r.id) === r) D.touch(r.id, done.at(-1));
			return done;
		},
		// a virtual desktop on a Linux machine, for a chat (desktop_start with a machine)
		async start(machineId, { width, height, label = null, session = null, by = 'tool' } = {}) {
			const m = D.paired?.()?.get(machineId); if (!m?.online) throw err(503, 'that machine is offline');
			const s = await m.call('desk.start', { width, height }).catch((e) => { throw err(e.status || 409, e.message); });
			const rec = { id: machineDeskId(machineId, s.id), kind: 'machine', machineId, machineName: m.label, agentId: s.id, virtual: true, vnc: true, os: m.info?.platform || 'linux',
				env: { DISPLAY: s.display, XAUTHORITY: s.xauthority }, width: s.width, height: s.height, label, session, by, created: Date.now(), lastSeen: Date.now() };
			D.recs.set(rec.id, rec); D.changed(rec);
			return rec;
		},
		// the machines' desktops as records: added, updated, dropped when a machine goes or a desktop ends
		async sync() {
			const R = D.paired?.(); if (!R) return;
			const want = new Map();
			for (const id of R.machines.machines.keys()) {
				const m = R.get(id); if (!m?.online) continue;
				const [caps, list] = await Promise.all([m.call('desk.caps', {}).catch(() => null), m.call('desk.list', {}).catch(() => null)]);
				if (!caps || !Array.isArray(list)) continue; // an older agent (no desktops), or it did not answer
				for (const x of list) want.set(machineDeskId(id, x.id), { m, x, caps });
			}
			for (const r of [...D.recs.values()]) {
				if (r.kind !== 'machine' || want.has(r.id)) continue;
				await d.kill(r); D.recs.delete(r.id); D.changed(r, { stopped: 'offline' });
			}
			for (const [rid, { m, x, caps }] of want) {
				const r = D.recs.get(rid);
				const fields = { machineName: m.label, vnc: Boolean(x.vnc), os: caps.os, hint: caps.hint || '', rdp: x.id === 'screen' && Boolean(caps.rdp), user: caps.user || '', ...(x.width ? { width: x.width, height: x.height } : {}) };
				if (r) { if (r.kind === 'machine') Object.assign(r, fields); continue; } // never over another kind
				const rec = { id: rid, kind: 'machine', machineId: m.id, agentId: x.id, virtual: x.kind === 'virtual', ...fields, label: null, session: null, by: 'user', created: Date.now(), lastSeen: Date.now() };
				D.recs.set(rid, rec); D.changed(rec);
			}
		},
		loop() { if (d.timer) return; const tick = () => d.sync().catch((e) => console.warn('[desktop] machine sync:', e.message)); d.timer = setInterval(tick, SYNC_MS); d.timer.unref?.(); tick(); }
	};
	return d;
}
