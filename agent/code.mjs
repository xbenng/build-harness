// VS Code on this computer, for "Open in VS Code" (docs/dev/remote-machines.md, "VS Code"): is its command line here, is a tunnel set
// up (`code tunnel`: signed in, a name, maybe a service), and is it running; start / stop / restart; and signing it in to GitHub or
// Microsoft: `code tunnel user login` prints a page and a short code, which build shows the person, and waits until they have approved.
// The login stays in VS Code's own store here; build never sees it. A first start names the tunnel and accepts Microsoft's licence for the
// VS Code server, so build asks the person before it sends `name`. Where VS Code is not installed, its command line alone (one small
// program, what `code tunnel` needs) can be fetched from Microsoft for this system and checked against the SHA-256 Microsoft gives for it.
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { promises as fsp } from 'node:fs';
import { childEnv } from './claude-proc.mjs';

const WIN = process.platform === 'win32';
const NAME = /^[A-Za-z0-9][A-Za-z0-9-]{0,19}$/; // VS Code: at most 20 letters, digits and -
const has = (f) => fsp.access(f).then(() => true, () => false);

// where the `code` that knows `tunnel` may be. In WSL, PATH also has Windows' own (/mnt/c/...): that one is the Windows machine's.
export function candidates({ env = process.env, home = os.homedir(), platform = process.platform } = {}) {
	if (env.BUILD_AGENT_CODE) return [env.BUILD_AGENT_CODE];
	if (platform === 'win32') return [env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'build-agent', 'vscode', 'code.exe'), env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'Microsoft VS Code', 'bin', 'code-tunnel.exe'), env.ProgramFiles && path.join(env.ProgramFiles, 'Microsoft VS Code', 'bin', 'code-tunnel.exe'), path.join(home, '.local', 'bin', 'code.exe')].filter(Boolean);
	const own = path.join(home, '.local/share/build-agent/vscode/code'), mac = platform === 'darwin' ? ['/Applications', path.join(home, 'Applications')].map((d) => path.join(d, 'Visual Studio Code.app/Contents/Resources/app/bin/code-tunnel')) : [];
	const dirs = String(env.PATH || '').split(':').filter((d) => d.startsWith('/') && !d.startsWith('/mnt/') && !/\/remote-cli$/.test(d)); // remote-cli: a VS Code window's helper, without `tunnel`
	return [...new Set([own, path.join(home, '.local/bin/code'), ...mac, '/usr/share/code/bin/code-tunnel', ...['/usr/local/bin', '/opt/homebrew/bin', '/usr/bin', ...dirs].map((d) => path.join(d, 'code'))])];
}
const run = (bin, args, ms = 15_000) => new Promise((resolve) => execFile(bin, args, { timeout: ms, windowsHide: true, env: childEnv({}), cwd: os.homedir() }, (e, out, err) => resolve({ ok: !e, out: String(out || ''), err: String(err || e?.message || '').trim().split('\n').slice(-3).join(' ').slice(0, 300) })));
const parse = (out) => { for (const l of out.split('\n')) { try { const j = JSON.parse(l); if (j && typeof j === 'object' && 'tunnel' in j) return j; } catch {} } return null; };

async function find() {
	for (const bin of candidates()) {
		if (!(await has(bin))) continue;
		const st = parse((await run(bin, ['tunnel', 'status'])).out);
		if (st) return { bin, st };
	}
	return null;
}
// { cli, name, state: 'connected'|'starting'|'stopped', service, signedIn, configured }
export async function status() {
	const f = await find(); if (!f) return { cli: null, name: null, state: 'stopped', service: false, signedIn: false, configured: false };
	const t = f.st.tunnel && typeof f.st.tunnel === 'object' ? f.st.tunnel : null, dir = process.env.VSCODE_CLI_DATA_DIR || path.join(os.homedir(), '.vscode', 'cli');
	const saved = await fsp.readFile(path.join(dir, 'code_tunnel.json'), 'utf8').then((x) => JSON.parse(x)?.name, () => null); // the name it last ran under
	const name = [t?.name, saved].find((n) => typeof n === 'string' && NAME.test(n)) || null, service = f.st.service_installed === true;
	const signedIn = Boolean(t) || (await run(f.bin, ['tunnel', 'user', 'show'])).ok;
	return { cli: f.bin, name, state: !t ? 'stopped' : t.tunnel === 'Connected' ? 'connected' : 'starting', service, signedIn, configured: signedIn && Boolean(name) };
}

let busy = null; // one change at a time
export function tunnel({ action, name = '' } = {}) {
	if (!['start', 'stop', 'restart'].includes(action)) return Promise.reject(new Error('action: start, stop or restart'));
	if (busy) return Promise.reject(new Error('The tunnel is already being changed.'));
	if (name && !NAME.test(String(name))) return Promise.reject(new Error('A tunnel name is up to 20 letters, digits and hyphens.'));
	busy = act(action, String(name || '')).finally(() => { busy = null; }); return busy;
}
async function act(action, first, { waitMs = 30_000 } = {}) {
	const s = await status(); s.name ||= first; // first: the name for a tunnel that never ran here
	if (!s.cli || !s.name || (!s.signedIn && action !== 'stop')) throw new Error(!s.cli ? 'VS Code is not installed on this computer.' : !s.signedIn ? 'Sign the tunnel in first.' : 'No VS Code tunnel is set up on this computer yet.');
	const must = async (args) => { const r = await run(s.cli, ['tunnel', ...args], 60_000); if (!r.ok) throw new Error(`code tunnel ${args[0]}: ${r.err || 'failed'}`); };
	if (action === 'stop') {
		// a service would start it again: it is taken out (the sign-in and the name stay, so Start brings the same tunnel back)
		if (s.service) await must(['service', 'uninstall']);
		if ((await status()).state !== 'stopped') await must(['kill']);
		return status();
	}
	if (action === 'restart' && s.state !== 'stopped') await must(['restart']);
	else if (s.state === 'stopped') {
		// a service, so it is back after a restart of the computer; where there is none (a container), a process of its own
		const r = await run(s.cli, ['tunnel', 'service', 'install', '--accept-server-license-terms', '--name', s.name], 60_000);
		if (!r.ok) spawn(s.cli, ['tunnel', '--accept-server-license-terms', '--name', s.name], { detached: true, stdio: 'ignore', windowsHide: true, env: childEnv({}), cwd: os.homedir() }).on('error', () => {}).unref();
	}
	const end = Date.now() + waitMs; let now;
	do { await new Promise((r) => setTimeout(r, WIN ? 1500 : 700)); now = await status(); } while (now.state !== 'connected' && Date.now() < end);
	return now;
}

/* ---------- sign-in ---------- */
let signing = null; // { child, url, code, provider, done, error }
const LOGIN_MS = 15 * 60_000;
// "...log into https://github.com/login/device and use code ABCD-1234" / "...open the page https://microsoft.com/devicelogin and enter the code ABCD12345..."
export function parseLogin(text) {
	const t = String(text).replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, ''), url = /https:\/\/(?:github\.com|(?:[a-z0-9-]+\.)*microsoft\.com|(?:[a-z0-9-]+\.)*microsoftonline\.com|aka\.ms)\/[^\s'"<>]*/i.exec(t)?.[0]?.replace(/[.,)]+$/, ''), code = /\bcode:?\s+([A-Z0-9]{4}-[A-Z0-9]{4}|[A-Z0-9]{8,12})\b/.exec(t)?.[1];
	return url && code ? { url, code } : null;
}
// action start {provider}: { url, code }; state: { waiting, error }; cancel
export async function login({ action, provider = 'github' } = {}) {
	if (action === 'cancel') { signing?.child.kill(); signing = null; return { ok: true }; }
	if (action === 'state') return signing ? { waiting: !signing.done, error: signing.error } : { waiting: false, error: null };
	if (action !== 'start') throw new Error('action: start, state or cancel');
	if (!['github', 'microsoft'].includes(provider)) throw new Error('provider: github or microsoft');
	const f = await find(); if (!f) throw new Error('VS Code is not installed on this computer.');
	signing?.child.kill();
	const child = spawn(f.bin, ['tunnel', 'user', 'login', '--provider', provider], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: childEnv({}), cwd: os.homedir() });
	const s = signing = { child, done: false, error: null }, cap = setTimeout(() => child.kill(), LOGIN_MS); cap.unref?.();
	let out = '';
	return new Promise((resolve, reject) => {
		const t = setTimeout(() => { child.kill(); reject(new Error('VS Code gave no sign-in link.')); }, 30_000);
		const on = (d) => { if (out.length < 20_000) out += d; const l = parseLogin(out); if (l) { clearTimeout(t); resolve(l); } };
		child.stdout.on('data', on); child.stderr.on('data', on);
		child.once('error', (e) => { clearTimeout(t); clearTimeout(cap); s.done = true; s.error = e.message; reject(e); });
		child.once('close', (rc) => { clearTimeout(t); clearTimeout(cap); s.done = true; if (rc !== 0) s.error = 'The sign-in did not finish. Start again.'; reject(new Error(rc === 0 ? 'It is already signed in.' : 'VS Code could not start the sign-in.')); }); // after a link: only the state changes
	});
}

/* ---------- the command line, from Microsoft ---------- */
const FEED = 'https://update.code.visualstudio.com/api/update';
const glibc = () => { try { return Boolean(process.report?.getReport?.().header.glibcVersionRuntime); } catch { return true; } };
// the builds for a system, best first. Linux: the glibc one, then the static (musl) one, which also runs where glibc is too old
export function builds({ platform = process.platform, arch = process.arch, gnu = platform === 'linux' && glibc() } = {}) {
	const a = { x64: 'x64', arm64: 'arm64', arm: 'armhf' }[arch];
	if (!a || (a === 'armhf' && !(platform === 'linux' && gnu))) return [];
	if (platform === 'linux') return [...(gnu ? [`cli-linux-${a}`] : []), ...(a === 'armhf' ? [] : [`cli-alpine-${a}`])];
	return platform === 'darwin' || platform === 'win32' ? [`cli-${platform}-${a}`] : [];
}
const MS = (u) => { try { const x = new URL(u); return x.protocol === 'https:' && /(^|\.)(microsoft\.com|visualstudio\.com)$/.test(x.hostname); } catch { return false; } };
let installing = null;
export function install(o) { return (installing ||= fetchCli(o).finally(() => { installing = null; })); }
async function fetchCli({ get = fetch, feed = FEED, trusted = MS, dest = WIN ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'build-agent', 'vscode') : path.join(os.homedir(), '.local/share/build-agent/vscode'), list = builds() } = {}) {
	if (!list.length) throw new Error(`Microsoft has no VS Code command line for ${process.platform} ${process.arch}.`);
	const exe = WIN ? 'code.exe' : 'code'; let why = '';
	for (const build of list) {
		const tmp = `${dest}.${process.pid}.tmp`;
		try {
			const ans = await get(`${feed}/${build}/stable/latest`, { signal: AbortSignal.timeout(20_000) }); if (!ans.ok) throw new Error(`Microsoft's update service answered ${ans.status}`);
			const j = await ans.json(); if (!trusted(j.url) || !/^[0-9a-f]{64}$/i.test(j.sha256hash || '')) throw new Error('Microsoft\'s update service gave no usable download');
			const r = await get(j.url, { signal: AbortSignal.timeout(120_000) }); if (!r.ok) throw new Error(`the download answered ${r.status}`);
			const buf = Buffer.from(await r.arrayBuffer());
			if (crypto.createHash('sha256').update(buf).digest('hex') !== j.sha256hash.toLowerCase()) throw new Error('the download does not match Microsoft\'s checksum; not installed');
			await fsp.rm(tmp, { recursive: true, force: true }); await fsp.mkdir(tmp, { recursive: true, mode: 0o700 });
			const ar = path.join(tmp, 'cli.archive'); await fsp.writeFile(ar, buf);
			const x = await run(WIN ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar', ['-xf', ar, '-C', tmp], 60_000); if (!x.ok) throw new Error(`could not unpack it: ${x.err}`); // macOS' and Windows' tar read zip too
			await fsp.rm(ar); if (!WIN) await fsp.chmod(path.join(tmp, exe), 0o755);
			const v = await run(path.join(tmp, exe), ['--version']); if (!v.ok) throw new Error(`${build} does not run here: ${v.err}`);
			await fsp.rm(dest, { recursive: true, force: true }); await fsp.mkdir(path.dirname(dest), { recursive: true }); await fsp.rename(tmp, dest);
			return status();
		} catch (e) { why = e.message; } finally { await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {}); }
	}
	throw new Error(`VS Code's command line could not be installed: ${why}`);
}
