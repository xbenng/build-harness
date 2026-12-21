// Open in VS Code on a paired machine: agent/code.mjs (against a stand-in `code`), lib/machine-code.mjs and the page's links
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import * as code from '../../agent/code.mjs';
import { MachineCode, target } from '../lib/machine-code.mjs';

const WIN = process.platform === 'win32';
// a `code` that keeps its state in files beside it: signed (a login), name, up, service
const FAKE = `#!/bin/sh
d=$(dirname "$0"); echo "$*" >> "$d/log"
n=$(cat "$d/up" 2>/dev/null)
case "$*" in
	"tunnel status") s=false; [ -f "$d/service" ] && s=true; if [ -n "$n" ]; then echo "{\\"tunnel\\":{\\"name\\":\\"$n\\",\\"tunnel\\":\\"Connected\\"},\\"service_installed\\":$s}"; else echo "{\\"tunnel\\":null,\\"service_installed\\":$s}"; fi;;
	"tunnel user show") [ -f "$d/signed" ] && echo "logged in" || { echo "not logged in"; exit 1; };;
	"tunnel user login"*) echo "To grant access to the server, please log into https://github.com/login/device and use code ABCD-1234"; while [ ! -f "$d/approve" ]; do sleep 0.05; done; touch "$d/signed";;
	"tunnel service install"*) [ -f "$d/noservice" ] && exit 1; touch "$d/service"; for a in "$@"; do l=$a; done; echo "$l" > "$d/up"; echo "{\\"name\\":\\"$l\\",\\"id\\":\\"x\\"}" > "$d/code_tunnel.json";;
	"tunnel service uninstall") rm -f "$d/service" "$d/up";;
	"tunnel kill") rm -f "$d/up";;
	"tunnel restart") ;;
	"tunnel --accept"*) for a in "$@"; do l=$a; done; echo "$l" > "$d/up";;
	*) exit 2;;
esac
`;
async function fake(files = []) {
	const d = await fsp.mkdtemp(path.join(os.tmpdir(), 'fake-code-')), was = [process.env.BUILD_AGENT_CODE, process.env.VSCODE_CLI_DATA_DIR];
	await fsp.writeFile(path.join(d, 'code'), FAKE, { mode: 0o755 }); for (const [f, x] of files) await fsp.writeFile(path.join(d, f), x);
	process.env.BUILD_AGENT_CODE = path.join(d, 'code'); process.env.VSCODE_CLI_DATA_DIR = d;
	return { d, log: () => fsp.readFile(path.join(d, 'log'), 'utf8'), done: async () => { [['BUILD_AGENT_CODE', was[0]], ['VSCODE_CLI_DATA_DIR', was[1]]].forEach(([k, v]) => { if (v == null) delete process.env[k]; else process.env[k] = v; }); await fsp.rm(d, { recursive: true, force: true }); } };
}

test('the tunnel: nothing set up, sign-in with a code, a named first start, stop keeps the name, start brings it back', { skip: WIN && 'the stand-in is a shell script' }, async () => {
	const f = await fake();
	try {
		assert.deepEqual(await code.status(), { cli: path.join(f.d, 'code'), name: null, state: 'stopped', service: false, signedIn: false, configured: false });
		await assert.rejects(code.tunnel({ action: 'start', name: 'lab-pc' }), /Sign the tunnel in/);
		assert.deepEqual(await code.login({ action: 'start' }), { url: 'https://github.com/login/device', code: 'ABCD-1234' });
		assert.deepEqual(await code.login({ action: 'state' }), { waiting: true, error: null });
		await fsp.writeFile(path.join(f.d, 'approve'), '');
		for (let i = 0; i < 100 && (await code.login({ action: 'state' })).waiting; i++) await new Promise((r) => setTimeout(r, 30));
		assert.deepEqual(await code.login({ action: 'state' }), { waiting: false, error: null });
		assert.equal((await code.status()).configured, false, 'signed in, no name yet');
		await assert.rejects(code.tunnel({ action: 'start' }), /No VS Code tunnel/); await assert.rejects(code.tunnel({ action: 'start', name: 'a b; rm' }), /letters, digits/);
		const up = await code.tunnel({ action: 'start', name: 'lab-pc' });
		assert.deepEqual([up.name, up.state, up.service, up.configured], ['lab-pc', 'connected', true, true]);
		const off = await code.tunnel({ action: 'stop' });
		assert.deepEqual([off.name, off.state, off.service, off.configured], ['lab-pc', 'stopped', false, true]);
		assert.equal((await code.tunnel({ action: 'start' })).state, 'connected');
		await assert.rejects(code.tunnel({ action: 'unregister' }), /action/); assert.doesNotMatch(await f.log(), /unregister|logout|prune/);
	} finally { await f.done(); }
});

test('where no service can be installed (a container) the tunnel runs as a process of its own; cancelling a sign-in ends it', { skip: WIN && 'the stand-in is a shell script' }, async () => {
	const f = await fake([['signed', ''], ['noservice', ''], ['code_tunnel.json', '{"name":"box"}']]);
	try {
		const up = await code.tunnel({ action: 'start' }); assert.deepEqual([up.name, up.state, up.service], ['box', 'connected', false]);
		assert.equal((await code.tunnel({ action: 'stop' })).state, 'stopped');
		await code.login({ action: 'start', provider: 'microsoft' }); await code.login({ action: 'cancel' }); assert.equal((await code.login({ action: 'state' })).waiting, false);
		await assert.rejects(code.login({ action: 'start', provider: 'x' }), /provider/);
	} finally { await f.done(); }
});

test('parseLogin: both providers\' words; WSL never takes Windows\' own code', () => {
	assert.deepEqual(code.parseLogin('To sign in, use a web browser to open the page https://microsoft.com/devicelogin and enter the code ABCDE1234 to authenticate.'), { url: 'https://microsoft.com/devicelogin', code: 'ABCDE1234' });
	assert.equal(code.parseLogin('log into https://evil.example.com/login and use code ABCD-1234'), null, 'only the providers\' own pages'); assert.equal(code.parseLogin('starting'), null);
	const c = code.candidates({ env: { PATH: '/usr/bin:/mnt/c/Program Files/Microsoft VS Code/bin:/x/bin/remote-cli:/opt/x' }, home: '/home/me', platform: 'linux' });
	assert.ok(c.includes('/opt/x/code') && !c.some((x) => /^\/mnt|remote-cli/.test(x)));
});

test('the download: the build for the system, Microsoft\'s own address, its checksum; one that does not run gives way to the next', { skip: WIN && 'the stand-in is a shell script' }, async () => {
	assert.deepEqual(code.builds({ platform: 'linux', arch: 'x64', gnu: true }), ['cli-linux-x64', 'cli-alpine-x64']); assert.deepEqual(code.builds({ platform: 'linux', arch: 'arm64', gnu: false }), ['cli-alpine-arm64']);
	assert.deepEqual([code.builds({ platform: 'darwin', arch: 'arm64' }), code.builds({ platform: 'win32', arch: 'x64' }), code.builds({ platform: 'linux', arch: 'arm', gnu: true }), code.builds({ platform: 'linux', arch: 'ppc64' })], [['cli-darwin-arm64'], ['cli-win32-x64'], ['cli-linux-armhf'], []]);
	const f = await fake(), dest = path.join(f.d, 'inst'), tgz = async (script) => { const d = await fsp.mkdtemp(path.join(f.d, 'mk-')); await fsp.writeFile(path.join(d, 'code'), script); execFileSync('tar', ['-czf', path.join(d, 'a.tgz'), '-C', d, 'code']); return fsp.readFile(path.join(d, 'a.tgz')); };
	const files = { bad: await tgz('#!/bin/sh\nexit 1\n'), good: await tgz('#!/bin/sh\necho 1.0\n') }; let sha = (b) => createHash('sha256').update(b).digest('hex'), url = (k) => `https://vscode.download.prss.microsoft.com/${k}`;
	const get = async (u) => { const k = /(bad|good)/.exec(u)[1]; return u.includes('/stable/latest') ? { ok: true, json: async () => ({ url: url(k), sha256hash: sha(files[k]) }) } : { ok: true, arrayBuffer: async () => files[k] }; };
	try {
		await code.install({ get, dest, list: ['bad', 'good'] }); assert.match(await fsp.readFile(path.join(dest, 'code'), 'utf8'), /echo 1\.0/);
		sha = () => 'a'.repeat(64); await assert.rejects(code.install({ get, dest, list: ['good'] }), /checksum/); sha = (b) => createHash('sha256').update(b).digest('hex');
		url = (k) => `https://microsoft.com.evil.example/${k}`; await assert.rejects(code.install({ get, dest, list: ['good'] }), /no usable download/); await assert.rejects(code.install({ get, dest, list: [] }), /no VS Code command line/);
		assert.match(await fsp.readFile(path.join(dest, 'code'), 'utf8'), /echo 1\.0/, 'a refused download leaves the installed one'); assert.deepEqual((await fsp.readdir(f.d)).filter((n) => /tmp$/.test(n)), []);
	} finally { await f.done(); }
});

test('target: automatic takes a running tunnel, else ssh; a picked way stays', () => {
	const run = { name: 'lab', state: 'connected' }, off = { name: 'lab', state: 'stopped' }, a = { use: 'auto', ssh: 'pc', tunnel: '' };
	assert.deepEqual(target(a, run), { kind: 'tunnel', host: 'lab', state: 'connected' }); assert.deepEqual(target(a, off), { kind: 'ssh', host: 'pc' }); assert.deepEqual(target({ ...a, ssh: '' }, off), { kind: 'tunnel', host: 'lab', state: 'stopped' });
	assert.deepEqual(target({ ...a, use: 'ssh' }, run), { kind: 'ssh', host: 'pc' }); assert.equal(target({ ...a, use: 'off' }, run), null); assert.deepEqual(target({ ...a, tunnel: 'typed' }, run), { kind: 'tunnel', host: 'typed' }); assert.equal(target({ ...a, ssh: '' }, null), null);
});

test('settings are checked and kept; an agent from before this says so; an offline machine shows what was last found', async () => {
	const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'machine-code-')); let answer = async () => ({ name: 'lab', state: 'connected', configured: true });
	const m = { label: 'Lab PC', platform: 'linux-x64', online: true, call: (...a) => answer(...a) }, mc = () => new MachineCode({ dir, remotes: () => ({ get: (id) => (id === 'lab-1' ? m : null) }) });
	try {
		const c = mc(); assert.throws(() => c.set('nope', {}), (e) => e.status === 404);
		for (const b of [{ ssh: '-oProxyCommand=x' }, { ssh: 'a b' }, { tunnel: 'x/y' }, { use: 'ssh' }, { use: 'other' }]) assert.throws(() => c.set('lab-1', b), (e) => e.status === 400, JSON.stringify(b));
		await c.set('lab-1', { use: 'auto', ssh: 'me@pc.example.com' }); assert.equal((await mc().view('lab-1')).ssh, 'me@pc.example.com');
		assert.equal((await c.view('lab-1')).target.host, 'lab');
		m.online = false; assert.equal((await c.view('lab-1', { fresh: true })).found.name, 'lab'); assert.throws(() => c.login('lab-1', 'start'), (e) => e.status === 409); m.online = true;
		answer = async () => { throw Object.assign(new Error('no method code.status'), { code: 'ENOMETHOD' }); }; assert.deepEqual((await c.view('lab-1', { fresh: true })).found, { old: true });
	} finally { await fsp.rm(dir, { recursive: true, force: true }); }
});
