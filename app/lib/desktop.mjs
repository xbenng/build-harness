// Virtual desktops (Ben, 2026-11-28: "stream and interact with a virtual desktop from the chat"; he approved the proposal in
// docs/research/2026-11-28-virtual-desktop-proposal.md and added: "build harness should be able to use it as a tool/framework for
// creating a virtual desktop so i can watch when click ops are happening").
//
// A desktop is TigerVNC's Xvnc on display :N (N from DESKTOP_BASE, 200 on the live service) with openbox in it, started by
// lib/desktop-run.sh. It listens for RFB ONLY on a unix socket in a 0700 runtime folder, and X clients need its cookie file, so
// nothing on the network and no other local user reaches it. The page (public/desktop/, noVNC) gets there through build's own
// WebSocket route (server.mjs upgrade handler → lib/wsbridge.mjs), behind the same gates as every /api call plus a one-time ticket.
// A chat's Claude drives it with the desktop_* tools (lib/desktoptools.mjs): DISPLAY + XAUTHORITY for its own programs, xdotool
// actions and screenshots through build, so Ben can watch the clicks happen live.
//
// Each desktop runs as its own transient systemd user service in build-desktop.slice (MemoryHigh/MemoryMax per desktop), which
// build.service's ExecStopPost does not stop: desktops survive deploys and restarts (programs a chat started on one do not: they live
// in that chat's scope, unless started with systemd-run into this slice, as desktop_start explains); the record
// lives in the runtime folder and is checked again at start. DESKTOP_SYSTEMD=0 (tests) starts them as plain detached processes.
// "Attach" desktops are existing X displays (e.g. the Playwright Xvfb :130) served on demand by x0vncserver, stopped soon after
// the last viewer leaves. "Tunnel" desktops (Ben, 2026-12-01) are Ben's tunnel machines with a desktop (lib/tunnel-desk.mjs): ids
// t-<name>, synced from `tunnel ls` every 15 s, served on demand by `tunnel vnc --unix` the same way; they have no X display here.
import { randomBytes } from 'node:crypto';
import { promises as fs, existsSync, chmodSync, writeFileSync, rmSync } from 'node:fs';
import { loadState } from './store.mjs';
import { execFile } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { sweepRam } from './secrets.mjs';
import { deskDrivers, err, clampInt, run, DESK_SLICE } from './desktop-drivers.mjs';
export { keyOk, DESK_SLICE, FIT_MAX_SIDE, FIT_MAX_AREA, X_ONLY } from './desktop-drivers.mjs';

const LIGHT_MIN_MB = 384; // a desktop that only runs an RDP or VNC client (lib/remoteconnect.mjs): Xvnc plus the client
export const ID_RE = /^([0-9]{1,4}|t-[a-z0-9._-]{1,40}|m-[a-z0-9-]{1,60}(?:\.[0-9]{1,4})?)$/; // a display number, t-<name> for a tunnel machine, m-<machine>[.<N>] for a paired machine's screen or virtual desktop (lib/machine-desk.mjs)
// MemAvailable from /proc/meminfo, in bytes (null where there is none)
export const memAvailable = async () => { const m = /^MemAvailable:\s+(\d+) kB/m.exec(await fs.readFile('/proc/meminfo', 'utf8').catch(() => '')); return m ? Number(m[1]) * 1024 : null; };
// Is there a systemd user manager? Only a clear "no" counts as none: no systemctl at all, "offline", or an empty reply (no bus). A probe
// that times out (3 s) or any other state (stopping, maintenance, an odd word) means systemd is there and busy: choosing the process path
// for the life of the server would quietly drop the slice caps on a box that has them.
export const systemdReachable = async (timeout = 3000) => {
	const r = await new Promise((resolve) => execFile('systemctl', ['--user', 'is-system-running'], { timeout, encoding: 'utf8' }, (e, stdout) => resolve({ e, out: String(stdout || '').trim() })));
	if (r.e?.code === 'ENOENT') return false;
	if (r.e?.killed || r.e?.signal) return true; // timed out
	return r.out !== '' && r.out !== 'offline';
};
// without systemd: what is free is the smaller of the box's MemAvailable and what is left of this cgroup's limit (a container's mem_limit)
export const cgroupAvailable = async () => {
	const host = await memAvailable(), rd = (f) => fs.readFile(f, 'utf8').catch(() => '');
	const [max, cur, stat] = await Promise.all([rd('/sys/fs/cgroup/memory.max'), rd('/sys/fs/cgroup/memory.current'), rd('/sys/fs/cgroup/memory.stat')]);
	const lim = Number(max.trim()), used = Number(cur.trim());
	if (!Number.isFinite(lim) || !Number.isFinite(used) || lim <= 0) return host; // "max" (no limit) or not cgroup v2
	const inactive = Number(/^inactive_file (\d+)/m.exec(stat)?.[1]) || 0; // page cache the kernel gives back
	const left = Math.max(0, lim - used + inactive);
	return host == null ? left : Math.min(host, left);
};
export const isTunnelId = (id) => String(id).startsWith('t-');
const LINKS_PER = 20; // chats one desktop can be docked in at once (the oldest link goes)

export class Desktops {
	constructor({ dir, base = 200, count = 40, max = 16, systemd = process.env.DESKTOP_SYSTEMD !== '0', firefox = '~/.local/opt/firefox/firefox', appEnv = {}, prefix = 'build-desktop', idleMs = 2 * 3600_000,
		memHigh = '2560M', memMax = '3G', minFreeMb = 0, memAvail = memAvailable, sliceLimits = null, maxW = 3840, maxH = 2400, onChange = () => {}, isWorking = () => false, cleanup = false, tunnel = null, showTunnel = true } = {}) {
		this.dir = dir || path.join(process.env.XDG_RUNTIME_DIR || os.tmpdir(), 'build-desktops');
		Object.assign(this, { base, count, max, systemd: systemd === 'auto' ? true : systemd, systemdMode: systemd, firefox, appEnv, prefix, idleMs, memHigh, memMax, minFreeMb, memAvail, sliceLimits, maxW, maxH, onChange, isWorking, cleanup, tunnel, showTunnel });
		this.recs = new Map();     // id -> record (saved in dir/desktops.json)
		this.viewers = new Map();  // id -> number of open WebSockets
		this.pubViewers = new Map(); // id -> number of public viewers (lib/share-desk.mjs)
		this.attachProcs = new Map(); // id -> x0vncserver child (attach desktops) or `tunnel vnc` child (tunnel machines)
		this.tickets = new Map();  // ticket -> { id, exp }
		this.starting = new Set(); // display numbers being started (reserved before the first await, so two starts never pick the same one)
		this.ensuring = new Map(); // id -> promise of an attach desktop's x0vncserver (or a tunnel machine's `tunnel vnc`) starting
		this.links = new Map();    // desktop id -> Map chat id -> when it was docked there (Ben, 2026-12-01 and 12-07); links.json
		this.timer = null;
		this.drivers = deskDrivers(this); // the per-kind mechanics (lib/desktop-drivers.mjs)
	}
	driver(r) { return this.drivers[r.kind]; }
	caps(id) { const r = typeof id === 'object' ? id : this.get(id); return this.driver(r).caps(r); }
	get file() { return path.join(this.dir, 'desktops.json'); }
	get linksFile() { return path.join(this.dir, 'links.json'); }
	/* A desktop docked in a chat (Ben, 2026-12-01 for tunnel machines; 2026-12-07 for every kind: "dock or open any desktop in any chat"):
	   the chat lists it with its own desktops (forChat), so the header pill, the dock beside the chat and the desktop_* tools' default
	   ("this chat's newest") all take it. A tunnel machine's link outlives the machine going offline (it docks again when it is back); a
	   desktop of build's own or an attached display loses its links when it stops or dies (display numbers are used again). Build's own
	   desktop always belongs to the chat that started it too (r.session): that chat needs no link. Kept in the runtime folder, written in
	   the background. */
	link(id, sid, on = true) {
		const r = this.get(id);
		if (r.session && r.session === sid) { if (on) return false; throw err(400, `${id} is this chat's own desktop: stop it to end it`); }
		const s = this.links.get(r.id) || new Map();
		if (on === s.has(sid)) return false;
		const gone = [];
		if (on) { s.set(sid, Date.now()); while (s.size > LINKS_PER) { const old = s.keys().next().value; s.delete(old); gone.push(old); } } else s.delete(sid);
		if (s.size) this.links.set(r.id, s); else this.links.delete(r.id);
		this.linksSave();
		console.log(`[desktop] ${r.id} ${on ? 'docked in' : 'taken out of'} chat ${String(sid).slice(0, 8)}`);
		this.changed(r, { chats: [...s.keys(), ...(on ? gone : [sid])] }); // the chat it left (or the oldest, past the cap) hears it too
		return true;
	}
	linksSave() {
		if (this.linksReadOnly) return;
		this.linksWrite = (this.linksWrite || Promise.resolve()).then(async () => {
			await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
			const tmp = `${this.linksFile}.tmp`; await fs.writeFile(tmp, JSON.stringify(Object.fromEntries([...this.links].map(([k, v]) => [k, Object.fromEntries(v)]))), { mode: 0o600 }); await fs.rename(tmp, this.linksFile);
		}).catch((e) => console.error('[desktop] links', e.message));
	}
	// a desktop that stopped or died: its links end (not a tunnel machine's). Returns the chats it was docked in, so they hear it
	endLinks(id) {
		const s = this.links.get(String(id)); if (!s || isTunnelId(id)) return [];
		this.links.delete(String(id)); this.linksSave();
		return [...s.keys()];
	}
	chatsOf(id) { return [...(this.links.get(String(id))?.keys() || [])]; }
	available() { return ['Xvnc', 'xauth'].every((c) => process.env.PATH.split(':').some((d) => existsSync(path.join(d, c)))); }
	async init() {
		// the runtime folder is made by the first start (launch), not here: every test server would otherwise leave one behind
		if (existsSync(this.dir)) chmodSync(this.dir, 0o700);
		// 'auto': systemd when a user manager answers (the maintainer's server), else detached process groups (a container). Without a systemd slice nothing caps
		// the desktops' memory, so the free-memory check reads the container's own limit (cgroup) too.
		if (this.systemdMode === 'auto') this.systemd = await systemdReachable();
		if (!this.systemd && this.memAvail === memAvailable) this.memAvail = cgroupAvailable;
		console.log(`[desktop] start path: ${this.systemd ? 'systemd user services' : 'detached processes'}`);
		const st = await loadState(this.file, () => [], { isOk: Array.isArray }), saved = st.data; this.readOnly = !st.writable; // unreadable at start: left as it is, never saved over (lib/store.mjs)
		// a restart cut every viewer off: 15 min of grace for them to come back (pages reconnect within ~10 s), not a fresh idle clock,
		// or a desktop nobody uses would live forever on a box that deploys build every hour or two
		const grace = Date.now() - this.idleMs + 15 * 60_000;
		for (const r of saved) if (r && ID_RE.test(String(r.id)) && r.kind === 'own') { r.lastSeen = Math.max(Number(r.lastSeen) || 0, grace); this.recs.set(String(r.id), r); }
		await this.prune();
		const ls = await loadState(this.linksFile, () => ({})); this.linksReadOnly = !ls.writable;
		for (const [id, v] of Object.entries(ls.data)) if (ID_RE.test(id) && v && typeof v === 'object') this.links.set(id, new Map(Object.entries(v).filter(([s, at]) => s && Number.isFinite(at)).slice(-LINKS_PER)));
		// links to a desktop of build's own that is gone (or a newer one on its number: made before it started), or to an attached display
		// (not kept across a restart), end here; a tunnel machine's wait for it to come online
		let dropped = false;
		for (const [id, s] of [...this.links]) {
			if (isTunnelId(id)) continue;
			const r = this.recs.get(id);
			for (const [sid, at] of [...s]) if (!r || at < r.created) { s.delete(sid); dropped = true; }
			if (!s.size) this.links.delete(id);
		}
		if (dropped) this.linksSave();
		if (this.sliceLimits && this.systemd) await this.limitSlice();
		this.timer = setInterval(() => this.sweep().catch((e) => console.error('[desktop] sweep', e.message)), 60_000); this.timer.unref?.();
		// the tunnel loop starts at the first setShowTunnel(): server.mjs's prefsLoad() says whether it is shown, so a hidden list is never asked for
		return this;
	}
	save() { if (this.readOnly || !existsSync(this.dir)) return; const own = [...this.recs.values()].filter((r) => r.kind === 'own'); writeFileSync(this.file, JSON.stringify(own, null, 1), { mode: 0o600 }); }
	sock(id) { return path.join(this.dir, `${id}.sock`); }
	auth(id) { return path.join(this.dir, `${id}.xauth`); }
	log(id) { return path.join(this.dir, `${id}.log`); }
	unit(id) { return `${this.prefix}-${id}`; }
	// the X display for programs (GTK, Qt and Firefox told to use it, not this box's Wayland socket); a tunnel machine has none
	env(id) { const r = this.get(id); return this.driver(r).env(r); }
	sink(id) { return this.unit(id); } // an own desktop's PipeWire null sink (lib/desktop-drivers.mjs sinkUp)
	audioOk() { return ['pactl', 'parec'].every((c) => process.env.PATH.split(':').some((d) => existsSync(path.join(d, c)))); }
	// raw audio from an own desktop's sink (lo = mu-law 24 kHz mono, hi = s16le 48 kHz stereo); refused for the other kinds
	audioStream(id, hi = false) { const r = this.get(id); return this.driver(r).audio(r, hi); }
	get(id) { const r = this.recs.get(String(id)); if (!r) throw err(404, `no desktop :${id}`); return r; }
	has(id) { return this.recs.has(String(id)); }
	// bare: without `public` (lib/share-desk.mjs judges from bare records; it is what fills `public` in)
	pub(r, bare = false) {
		const p = this.pub1(r);
		if (!bare && this.publicInfo) p.public = this.publicInfo(r.id);
		return p;
	}
	// the driver's own fields, then what every kind has: viewers, the chats it is docked in, Claude's last action, and what can be done (caps)
	pub1(r) { const drv = this.driver(r); return { ...drv.pub(r), viewers: this.viewers.get(r.id) || 0, chats: this.chatsOf(r.id), agentAt: r.agentAt || null, agentDid: r.agentDid || null, caps: drv.caps(r) }; }
	// build's own and attached desktops first, then the tunnel machines
	list(bare = false) { return [...this.recs.values()].sort((a, b) => (a.kind === 'tunnel') - (b.kind === 'tunnel') || a.created - b.created).map((r) => this.pub(r, bare)); }
	// for the Desktop page: also `seen`, when each was last watched or used (its "Idle 40 min"). Not in pub(): a chat's status carries that,
	// and it would change every minute while someone watches
	pageList() { return this.list().map((d) => ({ ...d, seen: this.recs.get(d.id)?.lastSeen || null })); }
	// the name of one of build's own desktops (the page's Rename); an RDP/VNC session is named by its computer
	rename(id, label) {
		const r = this.get(id);
		if (r.kind !== 'own' || r.remote) throw err(400, `${this.pub(r).display} cannot be renamed`);
		r.label = String(label ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 80) || null;
		this.save(); this.changed(r);
		return this.pub(r);
	}
	// this chat's desktops: the ones it started, and the ones docked in it (docked: true)
	// (most recent last: started, docked here or last used by Claude, whichever is later; the tools' default is the last one: review)
	forChat(sid, bare = false) {
		if (!sid) return [];
		const at = (d) => Math.max(d.created || 0, d.agentAt || 0, this.links.get(d.id)?.get(sid) || 0);
		// filtered on the bare records first; `public` (lib/share-desk.mjs) is added only to this chat's own
		return this.list(true).filter((r) => r.session === sid || this.links.get(r.id)?.has(sid)).map((r) => ({ ...r, ...(r.session !== sid ? { docked: true } : {}), ...(!bare && this.publicInfo ? { public: this.publicInfo(r.id) } : {}) })).sort((a, b) => at(a) - at(b));
	}
	changed(r, extra = {}) { try { this.onChange(r ? { ...this.pub(r), ...extra } : null); } catch (e) { console.error('[desktop] onChange', e.message); } }

	alive(r) { return this.driver(r).alive(r); }
	async prune() {
		let gone = false;
		for (const r of [...this.recs.values()]) {
			if (await this.alive(r)) continue;
			this.recs.delete(r.id); this.cleanFiles(r.id); await this.driver(r).gone(r); gone = true; console.log(`[desktop] :${r.id} is gone (found dead)`);
			const chats = this.endLinks(r.id); if (chats.length) this.changed(r, { stopped: 'found dead', chats });
		}
		if (gone) this.save();
		for (const r of this.recs.values()) await this.driver(r).refresh?.(r);
	}
	cleanFiles(id) { for (const f of [this.sock(id), this.auth(id), this.log(id), path.join(this.dir, `${id}-remote.log`)]) { try { rmSync(f, { force: true }); } catch {} } } // synchronous: gone when stop() returns
	freeDisplay() { return this.drivers.own.freeDisplay(); }

	async start({ label = null, session = null, by = 'user', width = 1280, height = 800, light = false } = {}) { // light: only an RDP/VNC client runs on it
		// the cap, then free RAM, then the cap again: from that second check up to starting.add() nothing awaits, so two starts at once
		// still count each other (and at the cap the "stop one of these" list wins over the memory message)
		if (this.usage().running >= this.max) throw err(409, this.fullMsg());
		const minMb = light ? Math.min(this.minFreeMb, LIGHT_MIN_MB) : this.minFreeMb; // the floor is sized for a browser; a client desktop needs a few hundred MB (Thomas, 2026-12-19: RDP refused on a 3 GB VM)
		if (minMb > 0) {
			const avail = await this.memAvail().catch(() => null);
			if (avail != null && avail < minMb * 1048576) throw err(503, `Only ${(avail / 1073741824).toFixed(1)} GB of memory is free on this box; a new desktop needs at least ${(minMb / 1024).toFixed(1)} GB free (the DESKTOP_MIN_FREE_MB setting). Stop a desktop (desktop_stop, or in the Desktop view) or a program you no longer need first.`);
		}
		if (this.usage().running >= this.max) throw err(409, this.fullMsg());
		const w = clampInt(width, 320, this.maxW, 1280) & ~1, h = clampInt(height, 240, this.maxH, 800) & ~1;
		const id = this.freeDisplay();
		this.starting.add(id);
		try { return await this.drivers.own.launch({ id, label, session, by, w, h }); } finally { this.starting.delete(id); }
	}
	// the cap on all desktops together (live service only): MemoryHigh/MemoryMax on build-desktop.slice, for this boot (--runtime), so the
	// setting stays the one source. It covers the desktops' units, remote_connect's clients and programs started with systemd-run into the
	// slice; a program a chat starts from its own shell counts to that chat's scope instead (the free-RAM check still sees it).
	async limitSlice() {
		const { high, max } = this.sliceLimits;
		await run('systemctl', ['--user', 'set-property', '--runtime', DESK_SLICE, `MemoryHigh=${high}`, `MemoryMax=${max}`])
			.then(() => console.log(`[desktop] ${DESK_SLICE}: MemoryHigh=${high} MemoryMax=${max}`), (e) => console.error(`[desktop] could not limit ${DESK_SLICE}: ${e.stderr || e.message}`));
	}
	// how many of build's own desktops run (and are starting) against the cap: the Desktop view's count, desktop_list's first line
	usage() { return { running: [...this.recs.values()].filter((r) => r.kind === 'own').length + this.starting.size, max: this.max }; }
	// the refusal at the cap (desktop_start, the Desktop view's Start, remote_connect): what is running and how to make room
	fullMsg() {
		const own = [...this.recs.values()].filter((r) => r.kind === 'own').sort((a, b) => a.created - b.created);
		const rows = own.slice(0, 8).map((r) => `:${r.id}${r.label ? ` "${String(r.label).slice(0, 40)}"` : ''}`).join(', ') + (own.length > 8 ? ` and ${own.length - 8} more` : '');
		return `All ${this.max} desktops are in use (the limit is ${this.max}, the DESKTOP_MAX setting). Stop one first (desktop_stop with its id, or in the Desktop view)${rows ? `: ${rows}` : ''}${this.starting.size ? ` (${this.starting.size} starting)` : ''}.`;
	}
	kill(r) { return this.driver(r).kill(r); }
	// build's own desktop ends; an attached display is no longer watched (it keeps running); a tunnel machine is not build's to stop
	async stop(id, why = 'stopped') {
		const r = this.get(id), drv = this.driver(r);
		drv.refuseStop?.(r);
		await drv.kill(r);
		this.recs.delete(r.id);
		const chats = this.endLinks(r.id);
		await drv.gone(r);
		// the chat's RAM-only secret forms (card details typed on this desktop) go with it (lib/secrets.mjs)
		if (r.session && ![...this.recs.values()].some((x) => x.session === r.session)) await sweepRam({ chatId: r.session }).catch(() => {});
		console.log(`[desktop] stop :${r.id} (${why})`);
		this.changed(r, { stopped: why, chats });
		return this.pub(r);
	}

	// existing X displays build can show (not its own): a live lock file, a socket. Labelled by the X server's command line.
	displays() { return this.drivers.attach.displays(); }
	async attach(id) {
		id = String(id);
		if (!ID_RE.test(id)) throw err(400, 'bad display');
		if (this.recs.has(id)) return this.pub(this.recs.get(id));
		const d = this.displays().find((x) => x.id === id);
		if (!d) throw err(404, `no X display :${id} to attach`);
		const rec = { id, kind: 'attach', label: d.server.split(' ')[0]?.split('/').pop() || 'display', by: 'user', created: Date.now(), lastSeen: Date.now() };
		this.recs.set(id, rec);
		console.log(`[desktop] attach :${id} (${d.server})`);
		this.changed(rec);
		return this.pub(rec);
	}
	// its RFB socket is up: build's own desktop is checked, an attached display's or a tunnel machine's server is started while watched
	// (one per desktop, however many viewers ask at once)
	async ensure(id) {
		const r = this.get(id), drv = this.driver(r);
		if (!drv.shared) return drv.ensure(r);
		if (!this.ensuring.has(r.id)) this.ensuring.set(r.id, drv.ensure(r).finally(() => this.ensuring.delete(r.id)));
		return this.ensuring.get(r.id);
	}
	/* The tunnel machine list (lib/tunnel-desk.mjs, the tunnel driver's sync()), every syncMs while shown. */
	tunnelLoop() {
		clearTimeout(this.tunnelT);
		if (!this.tunnel || this.tunnel.off || this.tunnelStopped) return;
		const gen = this.tunnelGen = (this.tunnelGen || 0) + 1; // a restart (the setting changed) ends the older loop after its sync
		const tick = async () => { try { await this.syncTunnel(); } catch (e) { console.error('[desktop] tunnel sync', e.message); } if (gen === this.tunnelGen) { this.tunnelT = setTimeout(tick, this.tunnel.syncMs); this.tunnelT.unref?.(); } };
		this.tunnelT = setTimeout(tick, 0); this.tunnelT.unref?.();
	}
	syncTunnel() { return this.drivers.tunnel.sync(); }
	// Settings → "Show tunnel machines" (prefs showTunnel)
	setShowTunnel(on) { on = on !== false; const was = this.showTunnel; this.showTunnel = on; if (!this.tunnelGen || on !== was) this.tunnelLoop(); }
	tunnelInfo() { const t = this.tunnel; return !t || t.off ? { ok: false, shown: false } : { ok: t.ok, shown: this.showTunnel, error: t.error, machines: this.showTunnel ? t.machines.length : 0, install: t.publicUrl || null }; }

	// one-time tickets for the WebSocket (30 s): the page asks over /api (all gates), then opens the socket with it
	ticket(id) {
		const r = this.get(id);
		const t = randomBytes(18).toString('base64url');
		const now = Date.now();
		for (const [k, v] of this.tickets) if (v.exp < now) this.tickets.delete(k);
		this.tickets.set(t, { id: r.id, exp: now + 30_000 });
		return t;
	}
	take(id, t) { const v = this.tickets.get(String(t || '')); if (!v) return false; this.tickets.delete(String(t)); return v.id === String(id) && v.exp >= Date.now(); }
	// public viewers (lib/share-desk.mjs) keep a tunnel machine's `tunnel vnc` running, never a desktop from its idle stop
	publicOpen(id) { this.pubViewers.set(String(id), (this.pubViewers.get(String(id)) || 0) + 1); }
	publicClose(id) { const n = (this.pubViewers.get(String(id)) || 0) - 1; if (n > 0) this.pubViewers.set(String(id), n); else this.pubViewers.delete(String(id)); }
	pruneViewers() { for (const id of this.pubViewers.keys()) if (!this.recs.has(id)) this.pubViewers.delete(id); }
	viewerOpen(id) { this.viewers.set(String(id), (this.viewers.get(String(id)) || 0) + 1); const r = this.recs.get(String(id)); if (r) { r.lastSeen = Date.now(); this.saveSoon(); this.changed(r); } }
	viewerClose(id) {
		id = String(id); const n = Math.max(0, (this.viewers.get(id) || 0) - 1);
		if (n) this.viewers.set(id, n); else this.viewers.delete(id);
		const r = this.recs.get(id); if (r) { r.lastSeen = Date.now(); this.saveSoon(); this.changed(r); }
	}
	// lastSeen / agentAt go to the runtime file too (at most every 5 s), so a restart does not forget recent use
	saveSoon() { if (this.saveT) return; this.saveT = setTimeout(() => { this.saveT = null; try { this.save(); } catch {} }, 5000); this.saveT.unref?.(); }
	// the agent did something on it: shown in the page ("Claude is clicking") and keeps it from going idle
	touch(id, did) { const r = this.get(id); r.agentAt = Date.now(); r.agentDid = did ? String(did).slice(0, 120) : null; r.lastSeen = r.agentAt; this.saveSoon(); this.changed(r); }

	// watched ones stay; the rest by kind: build's own stop after idleMs (unless their chat is working), an attached display is let go a
	// minute after its last viewer, a tunnel machine's `tunnel vnc` ends then (the machine stays listed)
	async sweep() {
		await this.prune(); this.pruneViewers();
		const now = Date.now();
		for (const r of [...this.recs.values()]) {
			if (this.viewers.get(r.id)) { r.lastSeen = now; this.saveSoon(); continue; }
			await this.driver(r).idle(r, now);
		}
	}

	// a picture of the screen: JPEG unless png; width scales it down (never up)
	async shot(id, o = {}) { const r = this.get(id); return this.driver(r).shot(r, o); }
	// a new screen size (build's own desktops only; lib/remoteconnect.mjs fits a VNC session with it)
	async resize(id, width, height) { const r = this.get(id); return this.driver(r).resize(r, width, height); }
	async size(id) { const r = this.get(id); return this.driver(r).size(r); }
	// a file to a desktop whose files do not land on this machine (a tunnel machine: its own Downloads folder); see routes/desktop.mjs
	localFiles(id) { const r = this.get(id); return this.driver(r).local !== false; }
	async sendFile(id, file, name) {
		const r = this.get(id), drv = this.driver(r);
		if (!drv.caps(r).upload || !drv.sendFile) throw err(400, `files cannot be sent to ${drv.pub(r).display}`);
		return drv.sendFile(r, file, name);
	}

	/* Input from an agent (or any local caller): xdotool on build's own and attached desktops, the machine's agent on a tunnel machine.
	   Each action is one of:
	   { click: [x, y], button?: 'left'|'right'|'middle', double?: true } · { move: [x, y] } · { drag: [x1, y1, x2, y2] }
	   { type: 'text' } · { key: 'ctrl+l' | 'Return' | ['ctrl+a', 'BackSpace'] } · { scroll: 'up'|'down'|'left'|'right', amount?: n, at?: [x, y] }
	   { wait: ms } (up to 10 s). Returns one line per action. */
	async act(id, actions, { shot = false, maxWidth = 0 } = {}) {
		const r = this.get(id);
		if (!Array.isArray(actions) || !actions.length) throw err(400, 'actions must be a non-empty list');
		if (actions.length > 100) throw err(400, 'at most 100 actions at once');
		return this.driver(r).act(r, actions, { shot, maxWidth });
	}
	stopTimer() {
		clearInterval(this.timer); clearTimeout(this.tunnelT); this.tunnelStopped = true; this.tunnelGen++; clearTimeout(this.saveT); if (this.saveT) { try { this.save(); } catch {} }
		for (const p of this.attachProcs.values()) { try { p.kill(); } catch {} }
		// a test instance's runtime folder goes with it when it holds no running desktop
		if (this.cleanup && ![...this.recs.values()].some((r) => r.kind === 'own')) { try { rmSync(this.dir, { recursive: true, force: true }); } catch {} }
	}
}
