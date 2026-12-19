// What differs by kind of desktop (Ben, 2026-12-07: "try to unify the remote desktop and virtual desktop and tunnel handlers as much as
// possible"; asked how far, he picked "Code + features"). lib/desktop.mjs's Desktops keeps everything the kinds share (records, links to
// chats, tickets, viewers, the idle sweep, the page's list) and hands the rest to the record's driver, one per kind:
//   own     build's own Xvnc desktop (lib/desktop-run.sh); an RDP/VNC session (lib/remoteconnect.mjs) is an own desktop with r.remote
//   attach  an X display already running on this machine, served by x0vncserver only while someone watches
//   tunnel  one of Ben's tunnel machines (lib/tunnel-desk.mjs, ids t-<name>), served by `tunnel vnc --unix` only while watched
// Every driver has the same members:
//   caps(r)      what can be done with it: { stop: 'end' | 'detach' | false, resize, audio, upload, shell, thumb, link } (the page
//                and the desktop_* tools read these instead of the kind; Desktops.pub() carries them as `caps`)
//   pub(r)       its own fields for the page and the tools (Desktops.pub() adds the shared ones)
//   alive(r) · ensure(r) (its RFB socket is up; shared: one start however many viewers ask) · kill(r) · gone(r) (after a stop or death)
//   idle(r, now) (the sweep, for one nobody watches) · refresh(r) (the sweep's prune, for one still alive)
//   env(r) (X display for programs) · shot(r, o) · act(r, actions, o) · size(r) · resize(r, w, h) · audio(r, hi)
//   sendFile(r, file, name) for a kind whose files go somewhere other than this machine's ~/Downloads (local: true kinds use that)
//   refuseStop(r) throws when it is not build's to stop.
import { machineDriver } from './machine-desk.mjs';
import { spawn, execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { promises as fs, existsSync, mkdirSync, readFileSync, readdirSync, openSync, closeSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { cleanEnv } from './term.mjs';
import { tunnelIds, NEW_MS } from './tunnel-desk.mjs';
import { pidRuns } from './proc-id.mjs';

const RUN = path.join(path.dirname(fileURLToPath(import.meta.url)), 'desktop-run.sh');
export const DESK_SLICE = 'build-desktop.slice';
export const X11 = '/tmp/.X11-unix';
export const FIT_MAX_SIDE = 8192, FIT_MAX_AREA = 4096 * 4096; // resize(): the largest desktop a VNC session may fit to
export const X_ONLY = { GDK_BACKEND: 'x11', QT_QPA_PLATFORM: 'xcb', MOZ_ENABLE_WAYLAND: '0' };
export const err = (status, msg) => Object.assign(new Error(msg), { status });
export const run = (cmd, args, opts = {}) => new Promise((resolve, reject) => execFile(cmd, args, { timeout: 15_000, maxBuffer: 32 << 20, encoding: 'buffer', ...opts }, (e, stdout, stderr) => {
	if (e) return reject(Object.assign(e, { stderr: String(stderr || '').trim(), stdout }));
	resolve(stdout);
}));
export const clampInt = (v, lo, hi, dflt) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : dflt; };
export const alivePid = (pid) => { if (!pid) return false; try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
// stop a detached process group: SIGTERM, wait up to 3 s for it to be gone, then SIGKILL (and a moment for that to land)
export const killGroup = async (pid, termMs = 3000) => {
	if (!Number.isInteger(pid) || pid <= 1) return; // never pid 0 / 1 (kill(-1) is everything, -0 our own group)
	const gone = () => { try { process.kill(-pid, 0); return false; } catch (e) { return e.code !== 'EPERM'; } };
	try { process.kill(-pid, 'SIGTERM'); } catch { return; }
	for (let t = 0; t < termMs && !gone(); t += 50) await new Promise((r) => setTimeout(r, 50));
	if (gone()) return;
	try { process.kill(-pid, 'SIGKILL'); } catch {}
	for (let t = 0; t < 1000 && !gone(); t += 50) await new Promise((r) => setTimeout(r, 50));
};
const there = (p) => fs.access(p).then(() => true, () => false);
// a display's lock file: 0 = none, -1 = unreadable (counted as taken), else the X server's pid
const lockPid = (n) => { try { return Number(readFileSync(`/tmp/.X${n}-lock`, 'utf8').trim()) || -1; } catch (e) { return e.code === 'ENOENT' ? 0 : -1; } };
// xdotool runs a chain of commands from one argument list ("key Return exec …" runs a program), so no key name may be one of them
const XDO_COMMANDS = new Set('getactivewindow getwindowfocus getwindowname getwindowclassname getwindowpid getwindowgeometry getdisplaygeometry search selectwindow help version behave behave_screen_edge click getmouselocation key keydown keyup mousedown mousemove mousemove_relative mouseup set_window type windowactivate windowfocus windowkill windowclose windowquit windowmap windowminimize windowmove windowraise windowlower windowreparent windowsize windowstate windowunmap set_num_desktops get_num_desktops set_desktop get_desktop set_desktop_for_window get_desktop_for_window get_desktop_viewport set_desktop_viewport exec sleep'.split(' '));
export const keyOk = (k) => typeof k === 'string' && k.length <= 64 && k.split('+').every((p) => /^[A-Za-z0-9_]{1,40}$/.test(p) && !XDO_COMMANDS.has(p.toLowerCase()));
const pt = (v, what) => { if (!Array.isArray(v) || v.length < 2 || !v.slice(0, 2).every((n) => Number.isFinite(Number(n)))) throw err(400, `${what} needs [x, y]`); return v.map((n) => Math.round(Number(n))); };
const noResize = () => { throw err(400, 'only build\'s own desktops can be resized'); };
const noSound = (r) => { throw err(404, `no sound for :${r.id} (only build's own desktops have it)`); };

export function deskDrivers(D) {
	const x = xDriver(D);
	return { own: ownDriver(D, x), attach: attachDriver(D, x), tunnel: tunnelDriver(D), machine: machineDriver(D) }; // machine: a paired machine's desktops (lib/machine-desk.mjs)
}

/* ---------- what build's own and attached desktops share: an X display on this machine (xdotool, ffmpeg) ---------- */
function xDriver(D) {
	const xenv = (r) => cleanEnv(D.driver(r).env(r));
	return {
		local: true, // files sent to it land in this machine's ~/Downloads, where its programs can open them
		pubX: (r) => ({ id: r.id, display: `:${r.id}`, kind: r.kind, label: r.label || null, session: r.session || null, by: r.by || 'user', created: r.created,
			width: r.width || null, height: r.height || null, audio: r.kind === 'own' && Boolean(r.audio),
			remote: r.remote ? { host: r.remote.host, protocol: r.remote.protocol, at: r.remote.at || null } : null }), // an RDP/VNC session on it (lib/remoteconnect.mjs)
		// a picture of the screen (ffmpeg's x11grab): JPEG unless png; width scales it down (never up)
		async shot(r, { width = 0, png = false, quality = 5 } = {}) {
			if (r.kind === 'attach' || !(await there(D.sock(r.id)))) { if (!(await there(`${X11}/X${r.id}`))) throw err(404, `desktop :${r.id} has ended`); }
			const vf = width ? ['-vf', `scale='min(${clampInt(width, 64, 4096, 640)},iw)':-2`] : [];
			return run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'x11grab', '-draw_mouse', '1', '-i', `:${r.id}`, '-frames:v', '1', ...vf,
				...(png ? ['-f', 'image2pipe', '-vcodec', 'png'] : ['-f', 'image2pipe', '-vcodec', 'mjpeg', '-q:v', String(clampInt(quality, 2, 20, 5))]), '-'], { env: xenv(r), timeout: 10_000 });
		},
		async size(r) {
			const out = String(await run('xdotool', ['getdisplaygeometry'], { env: xenv(r), encoding: 'utf8' })).trim().split(/\s+/).map(Number);
			if (D.recs.get(r.id) && out[0]) { r.width = out[0]; r.height = out[1]; }
			return { width: out[0], height: out[1] };
		},
		// input by xdotool on the desktop's display (the action format: Desktops.act)
		async act(r, actions) {
			const env = xenv(r);
			const xdo = (...a) => run('xdotool', a.map(String), { env, encoding: 'utf8' });
			const BTN = { left: 1, middle: 2, right: 3 };
			const done = [];
			for (const a of actions) {
				if (!a || typeof a !== 'object') throw err(400, 'each action is an object');
				if (a.click) {
					const [x, y] = pt(a.click, 'click'), b = BTN[a.button || 'left'];
					if (!b) throw err(400, 'button is left, right or middle');
					await xdo('mousemove', '--sync', x, y); await xdo('click', ...(a.double ? ['--repeat', 2, '--delay', 80] : []), b);
					done.push(`${a.double ? 'double-' : ''}${a.button && a.button !== 'left' ? a.button + '-' : ''}clicked ${x},${y}`);
				} else if (a.move) { const [x, y] = pt(a.move, 'move'); await xdo('mousemove', '--sync', x, y); done.push(`moved to ${x},${y}`); }
				else if (a.drag) {
					if (!Array.isArray(a.drag) || a.drag.length !== 4 || !a.drag.every((n) => Number.isFinite(Number(n)))) throw err(400, 'drag needs [x1, y1, x2, y2]');
					const [x1, y1, x2, y2] = a.drag.map((n) => Math.round(Number(n)));
					await xdo('mousemove', '--sync', x1, y1); await xdo('mousedown', 1);
					for (let i = 1; i <= 8; i++) await xdo('mousemove', '--sync', Math.round(x1 + ((x2 - x1) * i) / 8), Math.round(y1 + ((y2 - y1) * i) / 8));
					await xdo('mouseup', 1); done.push(`dragged ${x1},${y1} → ${x2},${y2}`);
				} else if (typeof a.type === 'string') {
					if (a.type.length > 20000) throw err(400, 'type: at most 20000 characters');
					await xdo('type', '--delay', clampInt(a.delay, 0, 200, 12), '--', a.type); done.push(`typed ${a.type.length} character${a.type.length === 1 ? '' : 's'}`);
				} else if (a.key) {
					const keys = (Array.isArray(a.key) ? a.key : [a.key]).map(String);
					if (!keys.length || keys.length > 50 || !keys.every(keyOk)) throw err(400, 'key: X key names joined with + (e.g. ctrl+l, Return, alt+F4, BackSpace)');
					for (const k of keys) await xdo('key', k); // one per call: never a list xdotool could read as a chain of commands
					done.push(`pressed ${keys.join(' ')}`);
				} else if (a.scroll) {
					const b = { up: 4, down: 5, left: 6, right: 7 }[a.scroll];
					if (!b) throw err(400, 'scroll is up, down, left or right');
					if (a.at) { const [x, y] = pt(a.at, 'at'); await xdo('mousemove', '--sync', x, y); }
					const n = clampInt(a.amount, 1, 50, 3);
					await xdo('click', '--repeat', n, '--delay', 30, b); done.push(`scrolled ${a.scroll} ${n}`);
				} else if (a.wait != null) { const ms = clampInt(a.wait, 0, 10_000, 500); await new Promise((res) => setTimeout(res, ms)); done.push(`waited ${ms} ms`); }
				else throw err(400, `unknown action ${JSON.stringify(a).slice(0, 80)}: use click, move, drag, type, key, scroll or wait`);
			}
			D.touch(r.id, done.at(-1));
			return done;
		}
	};
}

/* ---------- own: build's Xvnc desktops ---------- */
function ownDriver(D, x) {
	const own = {
		...x, shared: false,
		caps: (r) => ({ stop: 'end', resize: true, audio: Boolean(r.audio), upload: true, shell: true, thumb: true, link: true }),
		pub: x.pubX,
		async alive(r) {
			if (!(await there(D.sock(r.id)))) return false;
			if (r.pid) return alivePid(r.pid) && (await pidRuns(r.pid, 'desktop-run.sh')); // a reused pid is not ours
			const st = await run('systemctl', ['--user', 'is-active', `${D.unit(r.id)}.service`]).then((b) => String(b).trim(), (e) => String(e.stdout || '').trim());
			return st === 'active' || st === 'activating';
		},
		async ensure(r) { if (!(await own.alive(r))) { await D.stop(r.id, 'found dead').catch(() => {}); throw err(404, `desktop :${r.id} has ended`); } },
		async kill(r) {
			if (r.remote) await D.remoteKill?.(r)?.catch?.(() => {}); // an RDP/VNC client on it (lib/remoteconnect.mjs)
			// no systemd: the desktop's whole process group (desktop-run.sh, Xvnc, openbox): TERM, then KILL after 3 s; returns once it is gone
			if (r.pid && (await pidRuns(r.pid, 'desktop-run.sh'))) await killGroup(r.pid); // only ever our own script's group
			else await run('systemctl', ['--user', 'stop', `${D.unit(r.id)}.service`]).catch(() => {});
		},
		async gone(r) { D.cleanFiles(r.id); D.save(); await own.sinkDown(r.id); },
		async refresh(r) { r.audio = await own.sinkUp(r.id); }, // PipeWire restarted: its sinks are gone
		async idle(r, now) {
			if (r.session && D.isWorking(r.session)) { r.lastSeen = now; D.saveSoon(); return; }
			if (now - Math.max(r.lastSeen || 0, r.agentAt || 0, r.created) > D.idleMs) await D.stop(r.id, `idle ${Math.round(D.idleMs / 60000)} min`).catch(() => {});
		},
		// GTK, Qt and Firefox otherwise try this box's Wayland socket first and open nowhere Ben can see
		env: (r) => ({ DISPLAY: `:${r.id}`, XAUTHORITY: D.auth(r.id), PULSE_SINK: D.sink(r.id), ...X_ONLY, ...D.appEnv }),
		/* sound (Ben, 2026-11-29: "Yes, add audio too"): each own desktop has a PipeWire null sink named like its unit; programs on it
		   play there (PULSE_SINK in env() and in the desktop's session), and the page hears its monitor through audio() */
		async sinkUp(id) {
			if (!D.audioOk()) return false;
			const name = D.sink(id);
			const have = String(await run('pactl', ['list', 'short', 'sinks'], { encoding: 'utf8' }).catch(() => '')).split('\n').some((l) => l.split('\t')[1] === name);
			if (have) return true;
			return run('pactl', ['load-module', 'module-null-sink', `sink_name=${name}`, `sink_properties=device.description=build-desktop-:${id}`], { encoding: 'utf8' }).then(() => true, (e) => { console.error(`[desktop] no sound for :${id}: ${e.stderr || e.message}`); return false; });
		},
		async sinkDown(id) {
			if (!D.audioOk()) return;
			const mods = String(await run('pactl', ['list', 'short', 'modules'], { encoding: 'utf8' }).catch(() => ''));
			for (const l of mods.split('\n')) { const [mid, kind, args] = l.split('\t'); if (kind === 'module-null-sink' && new RegExp(`(^| )sink_name=${D.sink(id)}( |$)`).test(args || '')) await run('pactl', ['unload-module', mid]).catch(() => {}); }
		},
		// raw audio from the desktop's sink: lo = 8-bit mu-law, 24 kHz mono (~190 kbit/s); hi = 16-bit, 48 kHz stereo (~1.5 Mbit/s)
		audio(r, hi = false) {
			if (!D.audioOk()) throw err(503, 'no PipeWire/PulseAudio tools (pactl, parec) on this box');
			// never follow PipeWire elsewhere: when the sink goes (desktop stopped, PipeWire restarting) or is missing, parec ends
			// instead of moving to the box's default sound (review, 2026-11-29)
			return spawn('parec', ['-d', `${D.sink(r.id)}.monitor`, '--property=node.dont-reconnect=true', '--property=node.dont-fallback=true', ...(hi ? ['--format=s16le', '--rate=48000', '--channels=2'] : ['--format=ulaw', '--rate=24000', '--channels=1']), '--latency-msec=60'],
				{ env: cleanEnv(), stdio: ['ignore', 'pipe', 'ignore'] });
		},
		// Give it a new screen size through RandR (Xvnc follows it, and so do the page's viewer, by the RFB desktop-size message, and a full
		// screen window). For a VNC session's fit (lib/remoteconnect.mjs fit()): a Mac's screen is often larger than a desktop may start, so
		// it has its own limit, by area: iPhone Safari draws no canvas over 4096x4096 pixels' worth (16.7 M), and noVNC's canvas is the whole
		// screen even when fitted.
		async resize(r, width, height) {
			let w = clampInt(width, 320, FIT_MAX_SIDE, r.width || 1280), h = clampInt(height, 240, FIT_MAX_SIDE, r.height || 800);
			w += w & 1; h += h & 1; // even, like start()
			if (w * h > FIT_MAX_AREA) throw err(400, `${w}x${h} is larger than a desktop can be (${FIT_MAX_AREA} pixels)`);
			const env = cleanEnv(own.env(r)), xr = (...a) => run('xrandr', a.map(String), { env, encoding: 'utf8' });
			const output = /^(\S+) connected/m.exec(String(await xr('--query')))?.[1] || 'VNC-0';
			const mode = `build-${w}x${h}`;
			await xr('--newmode', mode, '60', w, w + 8, w + 16, w + 24, h, h + 1, h + 2, h + 3).catch(() => {}); // made before: BadName
			await xr('--addmode', output, mode).catch(() => {}); // added before
			await xr('--fb', `${w}x${h}`, '--output', output, '--mode', mode);
			r.width = w; r.height = h; D.save(); D.changed(r);
			return { width: w, height: h };
		},
		freeDisplay() {
			for (let n = D.base; n < D.base + D.count; n++) {
				const id = String(n);
				if (D.recs.has(id) || D.starting.has(id)) continue;
				// a lock whose X server is gone (killed, OOM) is stale: Xvnc clears it and the old socket itself, so the number is free again
				const pid = lockPid(n);
				if (pid === -1 || (pid && alivePid(pid))) continue;
				if (!pid && existsSync(`${X11}/X${n}`)) continue; // a socket with no lock here may be another X server's (its lock in another /tmp): leave it
				return id;
			}
			throw err(503, 'no free display number');
		},
		tail(id) { try { return readFileSync(D.log(id), 'utf8').trim().split('\n').slice(-3).join(' | ').slice(0, 400) || '(no log)'; } catch { return '(no log)'; } },
		async launch({ id, label, session, by, w, h }) {
			mkdirSync(D.dir, { recursive: true, mode: 0o700 });
			// the X cookie: X clients (the agent's browser, xdotool) need XAUTHORITY pointing at this file
			await fs.rm(D.auth(id), { force: true });
			closeSync(openSync(D.auth(id), 'w', 0o600));
			await run('xauth', ['-q', '-f', D.auth(id), 'add', `:${id}`, '.', randomBytes(16).toString('hex')]);
			const audio = await own.sinkUp(id); // before the session starts, so its programs find their sink
			const args = [RUN, id, String(w), String(h), D.sock(id), D.auth(id), D.log(id), D.sink(id)];
			const env = cleanEnv();
			const rec = { id, kind: 'own', label: label ? String(label).slice(0, 80) : null, session: session || null, by, created: Date.now(), width: w, height: h, lastSeen: Date.now() };
			if (D.systemd) {
				await run('systemd-run', ['--user', '--quiet', '--collect', `--unit=${D.unit(id)}`, `--slice=${DESK_SLICE}`, `--description=build desktop :${id}${label ? ` (${String(label).slice(0, 40)})` : ''}`,
					'-p', `MemoryHigh=${D.memHigh}`, '-p', `MemoryMax=${D.memMax}`, '-p', 'KillMode=control-group',
					...['HOME', 'PATH', 'LANG', 'USER'].filter((k) => env[k]).map((k) => `--setenv=${k}=${env[k]}`), '--', '/bin/sh', ...args], { env: cleanEnv() });
			} else {
				const p = spawn('/bin/sh', args, { env, detached: true, stdio: 'ignore', cwd: os.homedir() });
				p.unref(); rec.pid = p.pid;
			}
			// up once the RFB socket exists (Xvnc makes it after the X socket)
			const t0 = Date.now();
			while (!(await there(D.sock(id)))) {
				if (Date.now() - t0 > 8000) { await own.kill(rec).catch(() => {}); await own.sinkDown(id); throw err(500, `desktop :${id} did not start: ${own.tail(id)}`); }
				if (rec.pid && !alivePid(rec.pid)) { await own.sinkDown(id); throw err(500, `desktop :${id} did not start: ${own.tail(id)}`); }
				await new Promise((r) => setTimeout(r, 60));
			}
			rec.audio = audio;
			D.recs.set(id, rec); D.save();
			console.log(`[desktop] start :${id} ${w}x${h} by ${by}${session ? ` for ${session.slice(0, 8)}` : ''}${label ? ` (${rec.label})` : ''}`);
			D.changed(rec);
			return D.pub(rec);
		}
	};
	return own;
}

/* ---------- attach: an X display already running here ---------- */
function attachDriver(D, x) {
	const killProc = async (r) => { const p = D.attachProcs.get(r.id); D.attachProcs.delete(r.id); try { p?.kill(); } catch {} };
	return {
		...x, shared: true,
		caps: () => ({ stop: 'detach', resize: false, audio: false, upload: true, shell: true, thumb: true, link: true }),
		pub: x.pubX,
		// the X server behind it still runs (its lock file's pid): one that ended is pruned, and its links end with it (review, 2026-12-07)
		async alive(r) { try { return alivePid(Number((await fs.readFile(`/tmp/.X${r.id}-lock`, 'utf8')).trim())); } catch { return false; } },
		// its VNC server runs only while someone watches (one x0vncserver per display, however many viewers ask at once: Desktops.ensure)
		async ensure(r) {
			r.lastSeen = Date.now(); // a viewer is on its way: the sweep must not stop its server meanwhile (as for a tunnel machine)
			if (D.attachProcs.get(r.id)?.exitCode === null && (await there(D.sock(r.id)))) return;
			try { D.attachProcs.get(r.id)?.kill(); } catch {} // one that lost its socket
			await fs.mkdir(D.dir, { recursive: true, mode: 0o700 });
			await fs.rm(D.sock(r.id), { force: true });
			const p = spawn('x0vncserver', [`-display=:${r.id}`, '-rfbport=-1', `-rfbunixpath=${D.sock(r.id)}`, '-rfbunixmode=0600', '-SecurityTypes=None', '-AlwaysShared'],
				{ env: cleanEnv(), stdio: ['ignore', 'ignore', 'pipe'] });
			let errs = ''; p.stderr.on('data', (d) => { errs = (errs + d).slice(-2000); });
			p.on('exit', () => { if (D.attachProcs.get(r.id) === p) D.attachProcs.delete(r.id); });
			D.attachProcs.set(r.id, p);
			const t0 = Date.now();
			while (!(await there(D.sock(r.id)))) {
				if (p.exitCode !== null || Date.now() - t0 > 6000) { try { p.kill(); } catch {} throw err(500, `could not show :${r.id}: ${errs.trim().split('\n').slice(-2).join(' | ') || 'x0vncserver did not start'}`); }
				await new Promise((res) => setTimeout(res, 60));
			}
		},
		kill: killProc,
		gone: killProc,
		// a minute after its last viewer: let go of it, unless it is docked in a chat; then only its x0vncserver ends (like a tunnel
		// machine's `tunnel vnc`) and the record stays, so the chat keeps it (review, 2026-12-07)
		async idle(r, now) {
			if (now - r.lastSeen <= 60_000) return;
			if (!D.chatsOf(r.id).length) return void (await D.stop(r.id, 'nobody watching').catch(() => {}));
			if (D.attachProcs.has(r.id) && !D.ensuring.has(r.id)) { await killProc(r); console.log(`[desktop] :${r.id}: x0vncserver stopped (nobody watching; docked, so kept)`); }
		},
		env: (r) => ({ DISPLAY: `:${r.id}`, ...X_ONLY }),
		resize: noResize, audio: noSound,
		// existing X displays build can show (not its own): a live lock file, a socket. Labelled by the X server's command line.
		displays() {
			let names = [];
			try { names = readdirSync(X11); } catch {}
			const out = [];
			for (const n of names) {
				const m = /^X(\d{1,4})$/.exec(n); if (!m) continue;
				const id = m[1];
				if (D.recs.get(id)?.kind === 'own') continue;
				let pid = 0; try { pid = Number(readFileSync(`/tmp/.X${id}-lock`, 'utf8').trim()); } catch { continue; }
				if (!alivePid(pid)) continue;
				let cmd = ''; try { cmd = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean).join(' '); } catch {}
				out.push({ id, display: `:${id}`, server: cmd.slice(0, 120), attached: D.recs.has(id) });
			}
			return out.sort((a, b) => Number(a.id) - Number(b.id));
		}
	};
}

/* ---------- tunnel: Ben's tunnel machines (lib/tunnel-desk.mjs) ---------- */
// anyone can join, and only the name is cleaned by the relay: no control characters or long text reach Claude's tool output (review)
const clean = (v, n = 48) => (v == null || v === '' ? null : String(v).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029"`<>]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n) || null);
// what an action did, in the words the X drivers use (checked here, done by the machine's agent)
function describe(a) {
	if (!a || typeof a !== 'object') throw err(400, 'each action is an object');
	if (a.click) { const [x, y] = pt(a.click, 'click'); if (a.button && !['left', 'right', 'middle'].includes(a.button)) throw err(400, 'button is left, right or middle'); return `${a.double ? 'double-' : ''}${a.button && a.button !== 'left' ? a.button + '-' : ''}clicked ${x},${y}`; }
	if (a.move) { const [x, y] = pt(a.move, 'move'); return `moved to ${x},${y}`; }
	if (a.drag) { if (!Array.isArray(a.drag) || a.drag.length !== 4 || !a.drag.every((n) => Number.isFinite(Number(n)))) throw err(400, 'drag needs [x1, y1, x2, y2]'); const [x1, y1, x2, y2] = a.drag.map((n) => Math.round(Number(n))); return `dragged ${x1},${y1} → ${x2},${y2}`; }
	if (typeof a.type === 'string') { if (a.type.length > 5000) throw err(400, 'type: at most 5000 characters on a tunnel machine (30 ms each)'); return `typed ${a.type.length} character${a.type.length === 1 ? '' : 's'}`; }
	if (a.key) { const keys = (Array.isArray(a.key) ? a.key : [a.key]).map(String); if (!keys.length || keys.length > 50 || !keys.every(keyOk)) throw err(400, 'key: X key names joined with + (e.g. ctrl+l, Return, alt+F4, BackSpace)'); return `pressed ${keys.join(' ')}`; }
	if (a.scroll) { if (!['up', 'down', 'left', 'right'].includes(a.scroll)) throw err(400, 'scroll is up, down, left or right'); if (a.at) pt(a.at, 'at'); return `scrolled ${a.scroll} ${clampInt(a.amount, 1, 50, 3)}`; }
	if (a.wait != null) return `waited ${clampInt(a.wait, 0, 10_000, 500)} ms`;
	throw err(400, `unknown action ${JSON.stringify(a).slice(0, 80)}: use click, move, drag, type, key, scroll or wait`);
}
function tunnelDriver(D) {
	const T = () => D.tunnel;
	const t = {
		shared: true, local: false,
		// a file goes to the machine's own Downloads folder through `tunnel cp` (sendFile); its shell is `tunnel shell` (routes/term.mjs)
		caps: () => ({ stop: false, resize: false, audio: false, upload: Boolean(T()?.ok), shell: true, thumb: false, link: true }),
		pub(r) {
			const m = r.machine, joined = Date.parse(m.created) || 0;
			return { id: r.id, display: clean(m.name, 64) || r.id.slice(2), kind: 'tunnel', label: null, session: null, by: 'user', created: r.created, width: r.width || null, height: r.height || null, audio: false,
				error: r.err && Date.now() - r.err.at < 30_000 ? r.err.msg : null,
				tunnel: { id: m.id, name: clean(m.name, 64), hostname: clean(m.hostname), os: clean(m.os, 16), osVersion: clean(m.os_version), user: clean(m.user),
					addr: clean(m.last_addr, 64), ephemeral: Boolean(m.ephemeral), joined: joined || null, isNew: Boolean(joined) && Date.now() - joined < NEW_MS } };
		},
		alive: async () => true,
		refuseStop(r) { throw err(400, `${r.machine.name} is a tunnel machine: it is not build's to stop`); },
		// its `tunnel vnc --unix`: one per machine, stopped a minute after its last viewer (idle)
		async ensure(r) {
			const up = () => there(D.sock(r.id)); // async: this runs in the ticket request
			r.lastSeen = Date.now(); // a viewer is on its way (ticket, then the socket): the sweep must not stop it meanwhile (review)
			const cur = D.attachProcs.get(r.id);
			if (cur && cur.exitCode === null && !cur.signalCode && (await up())) return;
			try { cur?.kill(); } catch {}
			await fs.mkdir(D.dir, { recursive: true, mode: 0o700 });
			await fs.rm(D.sock(r.id), { force: true });
			let last = '';
			if (D.recs.get(r.id) !== r) throw err(404, `${r.machine.name} went offline`); // dropped by a sync during the awaits: spawn nothing
			const p = T().vnc(r.machine, D.sock(r.id), (msg) => { last = msg; r.err = { msg, at: Date.now() }; console.warn(`[desktop] ${r.id}: ${msg}`); D.changed(r); });
			p.on('exit', () => { if (D.attachProcs.get(r.id) === p) D.attachProcs.delete(r.id); });
			D.attachProcs.set(r.id, p);
			const t0 = Date.now();
			while (!(await up())) {
				if (p.exitCode !== null || p.signalCode || Date.now() - t0 > 8000 || D.recs.get(r.id) !== r) { try { p.kill(); } catch {} throw err(502, last || `could not open ${r.machine.name}'s desktop (tunnel vnc did not start)`); }
				await new Promise((res) => setTimeout(res, 60));
			}
			r.err = null; r.lastSeen = Date.now();
		},
		async kill(r) { const p = D.attachProcs.get(r.id); D.attachProcs.delete(r.id); try { p?.kill(); } catch {} },
		gone: async () => {},
		async idle(r, now) {
			if (D.pubViewers.get(r.id)) { r.lastSeen = now; return; } // public viewers (lib/share-desk.mjs) keep its `tunnel vnc` running
			if (now - r.lastSeen > 60_000 && D.attachProcs.has(r.id) && !D.ensuring.has(r.id)) { await t.kill(r); console.log(`[desktop] ${r.id}: tunnel vnc stopped (nobody watching)`); }
		},
		env(r) { throw err(400, `${r.machine.name} is a tunnel machine: it has no X display here (use desktop_act / desktop_screenshot)`); },
		async shot(r, { width = 0 } = {}) { const s = await T().shot(r.machine, { maxWidth: width ? clampInt(width, 64, 4096, 640) : 0 }); r.width = s.width; r.height = s.height; return s.jpg; },
		async size(r) { if (!r.width) await t.shot(r, { width: 64 }); return { width: r.width, height: r.height }; },
		resize: noResize, audio: noSound,
		// the agent there does the actions (same format); the lines say what was asked, as for xdotool
		async act(r, actions, { shot = false, maxWidth = 0 } = {}) {
			const done = actions.map(describe);
			D.touch(r.id, `doing: ${done.join(', ')}`); // the agent may take a while (typing is 30 ms a character): say what is under way
			const s = await T().act(r.machine, actions, { shot, maxWidth });
			if (s.jpg) { r.width = s.width; r.height = s.height; done.picture = s.jpg; }
			if (D.recs.get(r.id) === r) D.touch(r.id, done.at(-1)); // it may have gone offline meanwhile: the actions were still done
			return done;
		},
		// a file from Ben's phone or computer: into the machine's own Downloads folder (Ben, 2026-12-07), never over a file there
		sendFile: (r, file, name) => T().put(r.machine, file, name),
		/* The machine list: online machines with a desktop are records of kind 'tunnel'; the rest drop out (their `tunnel vnc` ends). Every
		   syncMs while shown (Desktops.tunnelLoop); the page and the tools only read the records. */
		async sync() {
			const tun = T();
			let ms = D.showTunnel ? await tun.sync() : (await tun.check(), []); // hidden: only whether it could be shown
			if (!D.showTunnel) ms = []; // hidden while the list was being read
			const ids = tunnelIds(ms), want = new Map();
			for (const m of ms) if (m.online && m.desktop) want.set(ids.get(m.id), m);
			for (const r of [...D.recs.values()]) {
				if (r.kind !== 'tunnel' || (want.has(r.id) && want.get(r.id).id === r.machine.id)) continue;
				await t.kill(r); D.recs.delete(r.id); await fs.rm(D.sock(r.id), { force: true }).catch(() => {});
				console.log(`[desktop] ${r.id} gone (${D.showTunnel ? 'offline or desktop off' : 'tunnel machines hidden'})`);
				D.changed(r, { stopped: 'offline' });
			}
			for (const [id, m] of want) {
				const r = D.recs.get(id);
				if (r) { if (r.kind === 'tunnel') r.machine = m; continue; } // never over another kind
				const rec = { id, kind: 'tunnel', machine: m, label: null, by: 'user', created: Date.parse(m.created) || Date.now(), lastSeen: Date.now() };
				D.recs.set(id, rec); console.log(`[desktop] ${id}: tunnel machine ${m.name} (${m.os || '?'}, ${m.last_addr || '?'}) is online`);
				D.changed(rec);
			}
		}
	};
	return t;
}
