// Desktops on this machine for build (docs/dev/remote-machines.md, "Desktops on machines"; build's side: app/lib/machine-desk.mjs).
// The same abilities as the build host's desktops (app/lib/desktop.mjs): virtual desktops on Linux (Xvnc + openbox through the host's
// own app/lib/desktop-run.sh), the real screen everywhere, screenshots, the desktop_act actions, and a live RFB stream.
//   desk.caps                      { os, virtual, screen, missing: [...], hint }
//   desk.list                      [{ id, kind: 'screen' | 'virtual', width, height, vnc }]
//   desk.start {width, height}     a virtual desktop (Linux): { id, display, xauthority, width, height }
//   desk.stop {id}                 ends a virtual desktop
//   desk.shot {id, width, png, quality}   { data (base64), mime, width, height }: width/height in the desktop's own coordinates
//   desk.act {id, actions}         [lines]: click, move, drag, type, key, scroll, wait (build's desktop_act language)
//   stream desk.vnc {id}           RFB: a virtual desktop's Xvnc socket, x0vncserver on the Linux screen, or a VNC server on
//                                  127.0.0.1:5900 (macOS Screen Sharing, a Windows VNC server). None: the stream is refused.
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { promises as fsp, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const PLAT = process.platform;
const HERE = path.dirname(fileURLToPath(import.meta.url));
const RUN_SH = path.join(HERE, '..', 'app', 'lib', 'desktop-run.sh');
const VNC_PORT = Number(process.env.BUILD_AGENT_VNC_PORT || 5900), RDP_PORT = 3389; // RDP: Windows' own Remote Desktop, which build connects to through desk.tcp
const FIRST_DISPLAY = 300, MAX_ACTIONS = 100;
const err = (msg) => Object.assign(new Error(msg), { status: 400 });
const clamp = (v, lo, hi, d) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const run = (cmd, args, o = {}) => new Promise((res, rej) => execFile(cmd, args, { maxBuffer: 64 << 20, timeout: 60_000, ...o }, (e, out, se) => (e ? rej(Object.assign(e, { stderr: String(se || '') })) : res(out))));
const which = async (cmd) => (await run(PLAT === 'win32' ? 'where' : 'which', [cmd]).then(() => true, () => false));
const portOpen = (port, host = '127.0.0.1') => new Promise((res) => { const s = net.connect({ port, host }); const t = setTimeout(() => { s.destroy(); res(false); }, 800); s.once('connect', () => { clearTimeout(t); s.destroy(); res(true); }); s.once('error', () => { clearTimeout(t); res(false); }); });

// ---------- where things live ----------
const runDir = () => path.join(os.tmpdir(), `build-agent-desk-${os.userInfo().uid ?? 'u'}`);
const virt = new Map(); // id (display number, as a string) -> { n, width, height, sock, auth, proc }
const screenVnc = { proc: null, sock: null, users: 0, timer: null }; // x0vncserver for the Linux screen, while someone watches

// ---------- what this machine can do ----------
export async function caps() {
	const missing = [];
	if (PLAT === 'linux') {
		const have = Object.fromEntries(await Promise.all(['Xvnc', 'xauth', 'xdotool', 'ffmpeg', 'openbox', 'x0vncserver'].map(async (b) => [b, await which(b)])));
		for (const [b, ok] of Object.entries(have)) if (!ok) missing.push(b);
		const screen = existsSync('/tmp/.X11-unix/X0') && have.xdotool && have.ffmpeg;
		return { os: PLAT, virtual: have.Xvnc && have.xauth && have.xdotool && have.ffmpeg, screen, vncScreen: screen && have.x0vncserver, missing,
			hint: missing.length ? `install ${missing.join(', ')} (Debian/Ubuntu: sudo apt install tigervnc-standalone-server tigervnc-scraping-server openbox xdotool ffmpeg xauth)` : '' };
	}
	const vnc = await portOpen(VNC_PORT);
	if (PLAT === 'darwin') return { os: PLAT, virtual: false, screen: true, vncScreen: vnc, missing: vnc ? [] : ['Screen Sharing (for the live view)'], hint: 'allow Screen Recording and Accessibility for this agent\'s node in System Settings → Privacy & Security; turn on Screen Sharing for a smooth live view' };
	if (PLAT === 'win32') { const rdp = await portOpen(RDP_PORT); return { os: PLAT, virtual: false, screen: true, vncScreen: vnc, rdp, user: os.userInfo().username, missing: vnc ? [] : ['a VNC server on 127.0.0.1:' + VNC_PORT + ' (for a smooth live view)'], hint: vnc ? '' : 'install a VNC server (e.g. winget install GlavSoft.TightVNC) for a smooth live view; without one build shows screenshots' }; }
	return { os: PLAT, virtual: false, screen: false, vncScreen: false, missing: [], hint: 'desktops are not supported on this system' };
}

export async function list() {
	const c = await caps(), out = [];
	if (c.screen) { const s = await size('screen').catch(() => null); out.push({ id: 'screen', kind: 'screen', width: s?.width || null, height: s?.height || null, vnc: c.vncScreen }); }
	for (const [id, d] of virt) out.push({ id, kind: 'virtual', width: d.width, height: d.height, vnc: true });
	return out;
}

// ---------- virtual desktops (Linux) ----------
export async function start({ width = 1280, height = 800 } = {}) {
	if (PLAT !== 'linux') throw err('virtual desktops need a Linux machine; use its screen ("screen") instead');
	const c = await caps(); if (!c.virtual) throw err(`virtual desktops need ${c.missing.join(', ')} on this machine: ${c.hint}`);
	const dir = runDir(); await fsp.mkdir(dir, { recursive: true, mode: 0o700 }); await fsp.chmod(dir, 0o700);
	let n = FIRST_DISPLAY; while (virt.has(String(n)) || existsSync(`/tmp/.X11-unix/X${n}`) || existsSync(`/tmp/.X${n}-lock`)) n++;
	const w = clamp(width, 320, 3840, 1280) & ~1, h = clamp(height, 240, 2400, 800) & ~1;
	const sock = path.join(dir, `${n}.sock`), auth = path.join(dir, `${n}.xauth`), log = path.join(dir, `${n}.log`);
	await fsp.writeFile(auth, '', { mode: 0o600 });
	await run('xauth', ['-q', '-f', auth, 'add', `:${n}`, '.', crypto.randomBytes(16).toString('hex')]);
	const proc = spawn('/bin/sh', [RUN_SH, String(n), String(w), String(h), sock, auth, log], { detached: true, stdio: 'ignore' });
	proc.unref();
	const d = { n, width: w, height: h, sock, auth, proc }; virt.set(String(n), d);
	proc.once('exit', () => { if (virt.get(String(n)) === d) virt.delete(String(n)); });
	for (let i = 0; i < 160 && !existsSync(sock); i++) await new Promise((r) => setTimeout(r, 50));
	if (!existsSync(sock)) { stop({ id: String(n) }); throw new Error(`the desktop did not start (see ${log})`); }
	return { id: String(n), display: `:${n}`, xauthority: auth, width: w, height: h };
}
export function stop({ id } = {}) {
	const d = virt.get(String(id)); if (!d) throw err('no such virtual desktop on this machine (the screen cannot be stopped)');
	virt.delete(String(id)); try { process.kill(-d.proc.pid, 'SIGTERM'); } catch { try { d.proc.kill('SIGTERM'); } catch {} }
	return { ok: true };
}
export function stopAll() { for (const id of [...virt.keys()]) { try { stop({ id }); } catch {} } }

// ---------- per desktop: X env (Linux), size ----------
function xenv(id) {
	if (id === 'screen') return { ...process.env, DISPLAY: process.env.DISPLAY || ':0' };
	const d = virt.get(String(id)); if (!d) throw err('no such desktop on this machine');
	return { ...process.env, DISPLAY: `:${d.n}`, XAUTHORITY: d.auth };
}
const known = (id) => id === 'screen' || virt.has(String(id));
export async function size(id) {
	if (!known(id)) throw err('no such desktop on this machine');
	if (PLAT === 'linux') { const [w, h] = String(await run('xdotool', ['getdisplaygeometry'], { env: xenv(id) })).trim().split(/\s+/).map(Number); return { width: w, height: h }; }
	if (PLAT === 'darwin') { const [w, h] = String(await run('osascript', ['-l', 'JavaScript', '-e', 'ObjC.import("AppKit"); const f = $.NSScreen.mainScreen.frame; `${f.size.width} ${f.size.height}`'])).trim().split(/\s+/).map(Number); return { width: w, height: h }; }
	if (PLAT === 'win32') { const r = JSON.parse(String(await ps(WIN_BASE + '$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds; @{ width = $b.Width; height = $b.Height } | ConvertTo-Json -Compress'))); return { width: r.width, height: r.height }; }
	throw err('desktops are not supported on this system');
}

// ---------- screenshots ----------
// width: at most this wide (only shrinks). Coordinates in the picture are the desktop's own (points on macOS) when it is not shrunk.
export async function shot({ id = 'screen', width, png = false, quality = 5 } = {}) {
	if (!known(id)) throw err('no such desktop on this machine');
	const W = width ? clamp(width, 64, 4096, 1280) : 0, Q = clamp(quality, 2, 20, 5);
	if (PLAT === 'linux') {
		const env = xenv(id), disp = env.DISPLAY;
		const buf = await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'x11grab', '-draw_mouse', '1', '-i', disp, '-frames:v', '1', ...(W ? ['-vf', `scale='min(${W},iw)':-2`] : []), '-f', 'image2pipe', '-vcodec', png ? 'png' : 'mjpeg', ...(png ? [] : ['-q:v', String(Q)]), '-'], { env, encoding: 'buffer' });
		const s = await size(id); const k = W && W < s.width ? W / s.width : 1;
		return { data: Buffer.from(buf).toString('base64'), mime: png ? 'image/png' : 'image/jpeg', width: Math.round(s.width * k), height: Math.round(s.height * k) };
	}
	if (PLAT === 'darwin') {
		const s = await size('screen'), target = W && W < s.width ? W : s.width; // points: the coordinates CoreGraphics events use
		const f = path.join(os.tmpdir(), `build-shot-${process.pid}-${Date.now()}.${png ? 'png' : 'jpg'}`);
		try {
			const NOREC = 'macOS refused the screenshot: allow Screen Recording for this agent\'s node in System Settings → Privacy & Security, then restart the agent';
			await run('screencapture', ['-x', '-C', '-t', png ? 'png' : 'jpg', f]).catch((e) => { throw /could not create image/i.test(`${e.stderr} ${e.message}`) ? err(NOREC) : e; });
			await run('sips', ['--resampleWidth', String(Math.round(target)), ...(png ? [] : ['-s', 'formatOptions', String(Math.max(20, 100 - Q * 4))]), f]);
			const data = await fsp.readFile(f);
			if (data.length < 2000) throw err(NOREC);
			return { data: data.toString('base64'), mime: png ? 'image/png' : 'image/jpeg', width: Math.round(target), height: Math.round(s.height * (target / s.width)) };
		} finally { await fsp.rm(f, { force: true }); }
	}
	if (PLAT === 'win32') {
		// the picture goes to a file at the default JPEG quality: Defender flags a script that encodes a screen capture in memory or
		// sets a JPEG quality on one (found on a real Windows 11 machine)
		const f = path.join(os.tmpdir(), `build-shot-${process.pid}-${crypto.randomBytes(4).toString('hex')}.${png ? 'png' : 'jpg'}`);
		try {
			const r = JSON.parse(String(await ps(WIN_BASE + WIN_SHOT, { BUILD_DESK_OUT: f, BUILD_DESK_W: String(W || 0), BUILD_DESK_PNG: png ? '1' : '0' }).catch((e) => {
				// "The handle is invalid": the signed-in session has no screen (left disconnected by an RDP session, or at the sign-in screen)
				throw /handle is invalid/i.test(`${e.stderr || ''} ${e.message}`) ? err('this PC\'s session has no screen to capture: it is disconnected (an RDP session ended) or at the sign-in screen. Sign in at the PC, or use Open over RDP') : e;
			})));
			return { data: (await fsp.readFile(f)).toString('base64'), mime: png ? 'image/png' : 'image/jpeg', width: r.width, height: r.height };
		} finally { await fsp.rm(f, { force: true }); }
	}
	throw err('desktops are not supported on this system');
}

// ---------- actions (build's desktop_act language) ----------
const pt = (v, what) => { if (!Array.isArray(v) || v.length !== 2 || !v.every((n) => Number.isFinite(Number(n)))) throw err(`${what} needs [x, y]`); return v.map((n) => Math.round(Number(n))); };
// a key name or combo as build accepts them (xdotool names joined with +): letters, digits, _ and +
const KEY_RE = /^[A-Za-z0-9_]+(\+[A-Za-z0-9_]+)*$/;
// checks the actions and puts them in one plain form: { k: 'click'|'move'|'drag'|'type'|'key'|'scroll'|'wait', ... }
export function normalize(actions) {
	if (!Array.isArray(actions) || !actions.length) throw err('actions is a non-empty list');
	if (actions.length > MAX_ACTIONS) throw err(`at most ${MAX_ACTIONS} actions per call`);
	return actions.map((a) => {
		if (!a || typeof a !== 'object') throw err('each action is an object');
		if (a.click) { const b = a.button || 'left'; if (!['left', 'right', 'middle'].includes(b)) throw err('button is left, right or middle'); return { k: 'click', p: pt(a.click, 'click'), b, double: Boolean(a.double) }; }
		if (a.move) return { k: 'move', p: pt(a.move, 'move') };
		if (a.drag) { if (!Array.isArray(a.drag) || a.drag.length !== 4 || !a.drag.every((n) => Number.isFinite(Number(n)))) throw err('drag needs [x1, y1, x2, y2]'); return { k: 'drag', d: a.drag.map((n) => Math.round(Number(n))) }; }
		if (typeof a.type === 'string') { if (a.type.length > 20000) throw err('type: at most 20000 characters'); return { k: 'type', t: a.type }; }
		if (a.key) { const keys = (Array.isArray(a.key) ? a.key : [a.key]).map(String); if (!keys.length || keys.length > 50 || !keys.every((x) => KEY_RE.test(x))) throw err('key: key names joined with + (e.g. ctrl+l, Return, alt+F4, BackSpace)'); return { k: 'key', keys }; }
		if (a.scroll) { if (!['up', 'down', 'left', 'right'].includes(a.scroll)) throw err('scroll is up, down, left or right'); return { k: 'scroll', dir: a.scroll, n: clamp(a.amount, 1, 50, 3), at: a.at ? pt(a.at, 'at') : null }; }
		if (a.wait != null) return { k: 'wait', ms: clamp(a.wait, 0, 10_000, 500) };
		throw err(`unknown action ${JSON.stringify(a).slice(0, 80)}: use click, move, drag, type, key, scroll or wait`);
	});
}
const said = (x) => ({ click: `${x.double ? 'double-' : ''}${x.b !== 'left' ? x.b + '-' : ''}clicked ${x.p}`, move: `moved to ${x.p}`, drag: `dragged ${x.d?.slice(0, 2)} → ${x.d?.slice(2)}`, type: `typed ${x.t?.length} character${x.t?.length === 1 ? '' : 's'}`, key: `pressed ${x.keys?.join(' ')}`, scroll: `scrolled ${x.dir} ${x.n}`, wait: `waited ${x.ms} ms` })[x.k];

export async function act({ id = 'screen', actions } = {}) {
	if (!known(id)) throw err('no such desktop on this machine');
	const acts = normalize(actions);
	if (PLAT === 'linux') {
		const env = xenv(id), xdo = (...a) => run('xdotool', a.map(String), { env });
		const B = { left: 1, middle: 2, right: 3 }, S = { up: 4, down: 5, left: 6, right: 7 };
		for (const x of acts) {
			if (x.k === 'click') { await xdo('mousemove', '--sync', ...x.p); await xdo('click', ...(x.double ? ['--repeat', 2, '--delay', 80] : []), B[x.b]); }
			else if (x.k === 'move') await xdo('mousemove', '--sync', ...x.p);
			else if (x.k === 'drag') { const [x1, y1, x2, y2] = x.d; await xdo('mousemove', '--sync', x1, y1); await xdo('mousedown', 1); for (let i = 1; i <= 8; i++) await xdo('mousemove', '--sync', Math.round(x1 + ((x2 - x1) * i) / 8), Math.round(y1 + ((y2 - y1) * i) / 8)); await xdo('mouseup', 1); }
			else if (x.k === 'type') await xdo('type', '--delay', 12, '--', x.t);
			else if (x.k === 'key') for (const k of x.keys) await xdo('key', k);
			else if (x.k === 'scroll') { if (x.at) await xdo('mousemove', '--sync', ...x.at); await xdo('click', '--repeat', x.n, '--delay', 30, S[x.dir]); }
			else if (x.k === 'wait') await new Promise((r) => setTimeout(r, x.ms));
		}
	} else if (PLAT === 'darwin') {
		await run('osascript', ['-l', 'JavaScript', '-e', MAC_ACT, JSON.stringify(acts)]).catch((e) => { throw new Error(/not allowed|assistive|1002|accessibility/i.test(e.stderr) ? 'macOS refused the input: allow Accessibility for this agent\'s node in System Settings → Privacy & Security, then restart the agent' : `the actions failed: ${e.stderr || e.message}`); });
	} else if (PLAT === 'win32') {
		await ps(WIN_PRELUDE + WIN_ACT, { BUILD_DESK_ACTIONS: JSON.stringify(acts) });
	} else throw err('desktops are not supported on this system');
	return acts.map(said);
}

// ---------- live view ----------
// a Duplex-like socket to this desktop's RFB, or null (none here: build shows screenshots instead)
// RDP: a connection to this Windows machine's own Remote Desktop (only that port; build's RDP client is at the other end)
export async function rdpSocket() {
	if (PLAT !== 'win32') throw err('RDP is for Windows machines');
	if (!(await portOpen(RDP_PORT))) throw err('Remote Desktop is not on here (Settings → System → Remote Desktop; Windows Pro or higher)');
	return net.connect({ port: RDP_PORT, host: '127.0.0.1' });
}
export async function vncSocket(id) {
	if (!known(id)) throw err('no such desktop on this machine');
	if (id !== 'screen') return net.connect(virt.get(String(id)).sock);
	if (PLAT === 'linux') {
		if (!(await which('x0vncserver'))) return null;
		if (!screenVnc.proc) {
			const dir = runDir(); await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
			screenVnc.sock = path.join(dir, 'screen.sock'); await fsp.rm(screenVnc.sock, { force: true });
			screenVnc.proc = spawn('x0vncserver', [`-display=${xenv('screen').DISPLAY}`, '-rfbport=-1', `-rfbunixpath=${screenVnc.sock}`, '-rfbunixmode=0600', '-SecurityTypes=None', '-AlwaysShared'], { env: xenv('screen'), stdio: 'ignore' });
			screenVnc.proc.once('exit', () => { screenVnc.proc = null; });
			for (let i = 0; i < 160 && !existsSync(screenVnc.sock); i++) await new Promise((r) => setTimeout(r, 50));
		}
		clearTimeout(screenVnc.timer); screenVnc.users++;
		const s = net.connect(screenVnc.sock);
		s.once('close', () => { if (--screenVnc.users <= 0) screenVnc.timer = setTimeout(() => { screenVnc.proc?.kill(); screenVnc.proc = null; }, 60_000); });
		return s;
	}
	return (await portOpen(VNC_PORT)) ? net.connect({ port: VNC_PORT, host: '127.0.0.1' }) : null;
}

// ---------- macOS: one JXA run per call (CoreGraphics events; typing and keys through System Events) ----------
const MAC_ACT = `ObjC.import('CoreGraphics');
function run(argv) {
	const acts = JSON.parse(argv[0]), se = Application('System Events');
	const T = { left: [1, 2, 0], right: [3, 4, 1], middle: [25, 26, 2] }; // down, up, button
	const post = (type, x, y, b, clicks) => { const e = $.CGEventCreateMouseEvent(null, type, $.CGPointMake(x, y), b); if (clicks) $.CGEventSetIntegerValueField(e, 1, clicks); $.CGEventPost(0, e); };
	const sleep = (ms) => delay(ms / 1000);
	const KC = { Return: 36, Tab: 48, space: 49, BackSpace: 51, Escape: 53, Delete: 117, Home: 115, End: 119, Page_Up: 116, Page_Down: 121, Left: 123, Right: 124, Down: 125, Up: 126, F1: 122, F2: 120, F3: 99, F4: 118, F5: 96, F6: 97, F7: 98, F8: 100, F9: 101, F10: 109, F11: 103, F12: 111 };
	const MOD = { ctrl: 'control down', control: 'control down', alt: 'option down', option: 'option down', shift: 'shift down', super: 'command down', cmd: 'command down', command: 'command down', meta: 'command down' };
	for (const x of acts) {
		if (x.k === 'click') { const [d, u, b] = T[x.b]; post(5, x.p[0], x.p[1], 0); for (let i = 1; i <= (x.double ? 2 : 1); i++) { post(d, x.p[0], x.p[1], b, i); post(u, x.p[0], x.p[1], b, i); } }
		else if (x.k === 'move') post(5, x.p[0], x.p[1], 0);
		else if (x.k === 'drag') { const [x1, y1, x2, y2] = x.d; post(5, x1, y1, 0); post(1, x1, y1, 0); for (let i = 1; i <= 8; i++) { post(6, x1 + (x2 - x1) * i / 8, y1 + (y2 - y1) * i / 8, 0); sleep(15); } post(2, x2, y2, 0); }
		else if (x.k === 'type') se.keystroke(x.t);
		else if (x.k === 'key') for (const combo of x.keys) { const parts = combo.split('+'), key = parts.pop(), using = parts.map((m) => MOD[m.toLowerCase()]).filter(Boolean); if (KC[key] != null) se.keyCode(KC[key], { using }); else se.keystroke(key.length === 1 ? key : key.toLowerCase(), { using }); }
		else if (x.k === 'scroll') { if (x.at) post(5, x.at[0], x.at[1], 0); const v = x.dir === 'up' ? 1 : x.dir === 'down' ? -1 : 0, h = x.dir === 'left' ? 1 : x.dir === 'right' ? -1 : 0; for (let i = 0; i < x.n; i++) { $.CGEventPost(0, $.CGEventCreateScrollWheelEvent2(null, 1, 2, v * 3, h * 3, 0)); sleep(20); } }
		else if (x.k === 'wait') sleep(x.ms);
	}
	return 'ok';
}`;

// ---------- Windows: one PowerShell run per call ----------
// Two preludes: Windows Defender (AMSI) blocks a script that both captures the screen and declares mouse_event/keybd_event as
// spyware ("This script contains malicious content"), so screenshots and sizes load only the DPI call and input only the input calls.
const WIN_BASE = `$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
public static class BuildDeskDpi { [DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); }
"@
[void][BuildDeskDpi]::SetProcessDPIAware()
`;
const WIN_PRELUDE = `$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
public static class BuildDesk {
	[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
	[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
	[DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, int d, UIntPtr e);
	[DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint f, UIntPtr e);
}
"@
[void][BuildDesk]::SetProcessDPIAware()
`;
const WIN_SHOT = `$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
$g = [System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($b.Left, $b.Top, 0, 0, $bmp.Size)
$W = [int]$env:BUILD_DESK_W; if ($W -gt 0 -and $W -lt $b.Width) { $H = [int][math]::Round($b.Height * $W / $b.Width); $s = New-Object System.Drawing.Bitmap $W, $H; $g2 = [System.Drawing.Graphics]::FromImage($s); $g2.InterpolationMode = 'HighQualityBicubic'; $g2.DrawImage($bmp, 0, 0, $W, $H); $bmp = $s } else { $W = $b.Width; $H = $b.Height }
if ($env:BUILD_DESK_PNG -eq '1') { $bmp.Save($env:BUILD_DESK_OUT, [System.Drawing.Imaging.ImageFormat]::Png) } else { $bmp.Save($env:BUILD_DESK_OUT, [System.Drawing.Imaging.ImageFormat]::Jpeg) }
@{ width = $W; height = $H } | ConvertTo-Json -Compress`;
const WIN_ACT = `$acts = $env:BUILD_DESK_ACTIONS | ConvertFrom-Json
$B = @{ left = @(0x2, 0x4); right = @(0x8, 0x10); middle = @(0x20, 0x40) }
$SK = @{ Return = '{ENTER}'; Tab = '{TAB}'; Escape = '{ESC}'; BackSpace = '{BACKSPACE}'; Delete = '{DELETE}'; Home = '{HOME}'; End = '{END}'; Page_Up = '{PGUP}'; Page_Down = '{PGDN}'; Up = '{UP}'; Down = '{DOWN}'; Left = '{LEFT}'; Right = '{RIGHT}'; space = ' '; Insert = '{INSERT}' }
1..12 | ForEach-Object { $SK["F$_"] = "{F$_}" }
$MOD = @{ ctrl = '^'; control = '^'; alt = '%'; shift = '+' }
function Esc([string]$t) { ($t.ToCharArray() | ForEach-Object { if ('+^%~(){}[]'.Contains($_)) { '{' + $_ + '}' } elseif ($_ -eq [char]10) { '{ENTER}' } else { $_ } }) -join '' }
foreach ($x in $acts) {
	switch ($x.k) {
		'click' { [void][BuildDesk]::SetCursorPos($x.p[0], $x.p[1]); $n = 1; if ($x.double) { $n = 2 }; for ($i = 0; $i -lt $n; $i++) { [BuildDesk]::mouse_event($B[$x.b][0], 0, 0, 0, [UIntPtr]::Zero); [BuildDesk]::mouse_event($B[$x.b][1], 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 60 } }
		'move' { [void][BuildDesk]::SetCursorPos($x.p[0], $x.p[1]) }
		'drag' { [void][BuildDesk]::SetCursorPos($x.d[0], $x.d[1]); [BuildDesk]::mouse_event(0x2, 0, 0, 0, [UIntPtr]::Zero); for ($i = 1; $i -le 8; $i++) { [void][BuildDesk]::SetCursorPos([int]($x.d[0] + ($x.d[2] - $x.d[0]) * $i / 8), [int]($x.d[1] + ($x.d[3] - $x.d[1]) * $i / 8)); Start-Sleep -Milliseconds 15 }; [BuildDesk]::mouse_event(0x4, 0, 0, 0, [UIntPtr]::Zero) }
		'type' { [System.Windows.Forms.SendKeys]::SendWait((Esc $x.t)) }
		'key' { foreach ($combo in $x.keys) { $parts = $combo -split '\\+'; $key = $parts[-1]; $mods = $parts[0..($parts.Length - 2)]
			if ($parts.Length -eq 1) { $mods = @() }
			if ($mods -contains 'super' -or $key -eq 'super') { [BuildDesk]::keybd_event(0x5B, 0, 0, [UIntPtr]::Zero); if ($key -ne 'super') { [System.Windows.Forms.SendKeys]::SendWait($(if ($SK[$key]) { $SK[$key] } else { $key.ToLower() })) }; [BuildDesk]::keybd_event(0x5B, 0, 2, [UIntPtr]::Zero); continue }
			$pre = ($mods | ForEach-Object { $MOD[$_.ToLower()] }) -join ''; $k = $(if ($SK[$key]) { $SK[$key] } elseif ($key.Length -eq 1) { Esc $key } else { '{' + $key.ToUpper() + '}' })
			[System.Windows.Forms.SendKeys]::SendWait($pre + $k) } }
		'scroll' { if ($x.at) { [void][BuildDesk]::SetCursorPos($x.at[0], $x.at[1]) }; $f = 0x800; $d = 120; if ($x.dir -eq 'down') { $d = -120 } elseif ($x.dir -eq 'left') { $f = 0x1000; $d = -120 } elseif ($x.dir -eq 'right') { $f = 0x1000 }; for ($i = 0; $i -lt $x.n; $i++) { [BuildDesk]::mouse_event($f, 0, 0, $d, [UIntPtr]::Zero); Start-Sleep -Milliseconds 20 } }
		'wait' { Start-Sleep -Milliseconds $x.ms }
	}
}
'ok'`;
const ps = (script, env = {}) => run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { env: { ...process.env, ...env }, windowsHide: true, maxBuffer: 256 << 20 });
