// The vault as a container, for real: brings up compose.yaml + compose.vault.yaml (build + vault only) as a throwaway project
// with fake secrets and a software passkey, then checks from outside (the page's routes) and from inside the build container
// as the build user (what a chat can do). Needs Docker and an image built at BUILD_TAG (default vaultsmoke):
//   BUILD_TAG=vaultsmoke docker compose build build && node app/test/docker-vault-smoke.mjs
// Removes the project, its volumes and its temporary folders at the end (KEEP=1 leaves them).
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, existsSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeAuthenticator } from './lib/authenticator.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const PORT = Number(process.env.SMOKE_PORT) || 3977, ORIGIN = `http://localhost:${PORT}`, PROJECT = 'vaultsmoke';
const TAG = process.env.BUILD_TAG || 'vaultsmoke';
const ENVFILE = path.join(ROOT, '.env');
if (existsSync(ENVFILE)) { throw new Error('there is a .env here; run this in a checkout without one'); }
const T = mkdtempSync(path.join(os.tmpdir(), 'vault-smoke-'));
for (const d of ['data', 'home', 'workspace']) mkdirSync(path.join(T, d));
const env = { PATH: process.env.PATH, HOME: process.env.HOME, XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR || '' };
writeFileSync(ENVFILE, [`COMPOSE_FILE=compose.yaml:compose.vault.yaml`, `COMPOSE_PROJECT_NAME=${PROJECT}`, `BUILD_TAG=${TAG}`, `BUILD_PORT=${PORT}`,
	`BUILD_UID=${process.getuid()}`, `BUILD_GID=${process.getgid()}`, `PUBLIC_ORIGIN=${ORIGIN}`, 'DIRECT_ALLOW=172.29.88.1', 'VOICE_ON=0', 'UPDATE_MODE=off',
	`DATA_HOST_DIR=${T}/data`, `HOME_HOST_DIR=${T}/home`, `PROJECTS_HOST_DIR=${T}/workspace`].join('\n') + '\n');

// the passkey as build's auth.json keeps it: a COSE key
const pk = makeAuthenticator({ origin: ORIGIN });
const jwk = pk.publicKey.export({ format: 'jwk' }), xy = (k) => Buffer.from(jwk[k], 'base64url');
const cose = Buffer.concat([Buffer.from('a50102032620012158' + '20', 'hex'), xy('x'), Buffer.from('225820', 'hex'), xy('y')]);
writeFileSync(path.join(T, 'data/auth.json'), JSON.stringify({ passkeys: [{ ...pk.record(), publicKey: cose.toString('base64url') }] }), { mode: 0o600 });

const compose = (...a) => execFileSync('docker', ['compose', ...a], { cwd: ROOT, env, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
const inBuild = (args, input, user = `${process.getuid()}:${process.getgid()}`) => spawnSync('docker', ['compose', 'exec', '-T', '-u', user, 'build', ...args], { cwd: ROOT, env, input, encoding: 'utf8', timeout: 90_000 });
const admin = (args, input) => spawnSync('docker', ['compose', 'exec', '-T', 'vault', 'vault', ...args], { cwd: ROOT, env, input, encoding: 'utf8' });
// one request on the shared socket, as any chat could send it
const CLIENT = "const n=require('net');let i='';process.stdin.on('data',d=>i+=d).on('end',()=>{const s=n.createConnection('/run/vault/vault.sock');let o='';s.on('data',d=>o+=d).on('close',()=>process.stdout.write(o)).on('error',e=>process.stdout.write(JSON.stringify({ok:false,error:e.code})));s.write(i+'\\n')})";
const sock = (req, user) => JSON.parse(inBuild(['node', '-e', CLIENT], JSON.stringify(req), user).stdout || '{}');

let failed = 0, passed = 0;
const check = (name, ok, got) => { if (ok) { passed++; console.log(`  ok   ${name}`); } else { failed++; console.log(`  FAIL ${name}  ${got === undefined ? '' : JSON.stringify(got).slice(0, 400)}`); } };

let cookie = '';
const api = async (method, url, body, again = true) => {
	// a connection left idle while a docker command ran may have been closed by the server: once more
	let r; try { r = await fetch(ORIGIN + url, { method, headers: { origin: ORIGIN, ...(cookie ? { cookie } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) }); } catch (e) { if (again) return api(method, url, body, false); throw e; }
	const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
	return { status: r.status, body: await r.json().catch(() => ({})) };
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const CHAT = { chat: '0123abcd-0000-4000-8000-000000000000', title: 'smoke chat' };
const VALUE = 'FAKE-smoke-token-5f3a9c1e77';
const runReq = (script, extra = {}) => ({ run: { argv: ['bash', '-c', script], cwd: '/workspace', env: {}, inject: { how: 'env', var: 'TOKEN' }, timeout_s: 30, ...extra } });
// check -> sign the vault's challenge -> use
const approved = (name, mode, req, tweak = (x) => x) => {
	const c = sock({ op: 'check', name, mode, ...req, for: CHAT });
	if (!c.challenge) return { ok: false, error: `no challenge: ${c.decision} ${c.reason || c.error}` };
	return sock(tweak({ op: 'use', name, mode, ...req, for: CHAT, assertion: pk.sign({ challenge: c.challenge, rpId: c.rp_id }) }));
};
// an admin change from the Vault page, signed when the vault asks
const signedPage = async (action, b) => {
	const o = await api('POST', '/api/vault/options', { action, ...b });
	return api('POST', `/api/vault/${action}`, o.body.stage2 ? { ...b, assertion: pk.sign(o.body.options) } : b);
};

try {
	compose('up', '-d', '--no-build', 'build', 'vault');
	for (let i = 0; i < 60; i++) { try { if ((await fetch(`${ORIGIN}/healthz`)).ok) break; } catch {} await sleep(500); }
	const lo = await api('POST', '/api/auth/login/options', {});
	const lv = await api('POST', '/api/auth/login/verify', { response: pk.sign(lo.body.options || lo.body) });
	check('signed in to build with the test passkey', lv.status === 200 && cookie, lv);

	console.log('the server');
	const who = inBuild(['sh', '-c', 'for p in /proc/[0-9]*; do c=$(tr "\\0" " " <$p/cmdline 2>/dev/null); case "$c" in *"--disable-sigusr1 --no-global-search-paths server.mjs ") echo "server ${p#/proc/} $(grep ^Uid: $p/status | cut -f2)";; "python3 -I /opt/build/vault/helper.py ") echo "helper ${p#/proc/} $(grep ^Uid: $p/status | cut -f2)";; esac; done']).stdout;
	const spid = /^server (\d+) (\d+)$/m.exec(who), hpid = /^helper (\d+) (\d+)$/m.exec(who);
	check('server runs as the build user, helper as root', spid && hpid && spid[2] === String(process.getuid()) && hpid[2] === '0', who);
	const peek = (pid, f) => inBuild(['sh', '-c', `head -c 16 /proc/${pid}/${f} >/dev/null 2>&1 && echo readable || echo no`]).stdout.trim();
	check('a chat cannot read the server’s environment', peek(spid?.[1], 'environ') === 'no');
	check('a chat cannot open the server’s memory', inBuild(['sh', '-c', `exec 3</proc/${spid?.[1]}/mem && echo readable || echo no`]).stdout.trim() !== 'readable');
	check('a chat cannot read the helper’s environment', peek(hpid?.[1], 'environ') === 'no');
	const usr1 = inBuild(['sh', '-c', `kill -USR1 ${spid?.[1]}; sleep 2; curl -s -m 2 http://127.0.0.1:9229/json/list || echo closed`]).stdout.trim();
	check('SIGUSR1 opens no inspector', usr1 === 'closed', usr1);
	check('the server survived it', (await api('GET', '/api/vault')).status === 200);
	check('chats get no new privileges', /NoNewPrivs:\s+1/.test(inBuild(['cat', `/proc/${spid?.[1]}/status`]).stdout));
	check('no store or key in the build container', inBuild(['sh', '-c', 'ls -A /var/lib/vault /var/lib/vault-key /run/vault-admin 2>/dev/null | grep -v : | grep . || echo empty']).stdout.trim() === 'empty');
	check('the socket folder is not writable there', inBuild(['sh', '-c', 'rm -f /run/vault/vault.sock 2>/dev/null && echo removed || echo no']).stdout.trim() === 'no');
	check('…not even by the container’s root', inBuild(['sh', '-c', 'rm -f /run/vault/vault.sock 2>/dev/null && echo removed || echo no'], undefined, '0').stdout.trim() === 'no');
	check('a chat cannot pose as the helper', sock({ op: 'helper' }).code === 'forbidden');
	check('another user of the container is refused', sock({ op: 'list' }, '12345').ok !== true);
	check('the SDK still starts claude', inBuild(['node', 'tools/sdk-handshake.mjs']).status === 0);

	console.log('what runs as root');
	const asDefault = (args) => spawnSync('docker', ['compose', 'exec', '-T', 'build', ...args], { cwd: ROOT, env, encoding: 'utf8', timeout: 90_000 });
	check('node run into the container runs as the build user', asDefault(['node', '-e', 'console.log(process.getuid(), process.env.HOME)']).stdout.trim() === `${process.getuid()} /home/build`);
	check('claude run into the container runs as the build user', asDefault(['claude', '--version']).status === 0 && /setpriv/.test(asDefault(['cat', '/usr/local/bin/claude']).stdout));
	check('root’s home is not the chats’', asDefault(['printenv', 'HOME']).stdout.trim() === '/root');
	inBuild(['sh', '-c', 'printf \'url = "file:///etc/hostname"\\noutput = "/usr/local/from-a-chat"\\n\' > /home/build/.curlrc']);
	asDefault(['curl', '-fsS', '-o', '/dev/null', 'http://127.0.0.1:3009/healthz']); // as the health check and the updater do
	check('a chat’s .curlrc does nothing for root', asDefault(['test', '-e', '/usr/local/from-a-chat']).status === 1);

	console.log('before any device is trusted');
	check('saving a new secret works', sock({ op: 'put', name: 'smoke/token', value: VALUE, policy: 'allow', file_ok: true }).ok === true);
	const before = sock({ op: 'check', name: 'smoke/token', mode: 'run', ...runReq('true'), for: CHAT });
	check('an unsigned put could not loosen it, and nothing can be approved', before.decision === 'deny' && /enroll/.test(before.reason), before);
	check('enrol without a code is refused', sock({ op: 'enroll_challenge', code: 'AAAAA-AAAAA' }).code === 'forbidden');
	check('a chat cannot open an enrolment', sock({ op: 'enroll_open' }).code === 'forbidden');

	console.log('trusting a device');
	const e = admin(['enroll']); const code = /Code: ([A-Z0-9-]+)/.exec(e.stdout)?.[1];
	check('the host command prints a code', Boolean(code), e.stderr || e.stdout);
	check('the page refuses a wrong code', (await api('POST', '/api/vault/enroll-options', { code: 'AAAAA-AAAAA' })).status === 403);
	const eo = await api('POST', '/api/vault/enroll-options', { code });
	const forged = makeAuthenticator({ origin: ORIGIN, id: pk.id });
	const fr = await api('POST', '/api/vault/enroll', { code, assertion: forged.sign(eo.body.options) });
	check('a signature from another key under that id is refused', fr.status === 401, fr);
	const eo2 = await api('POST', '/api/vault/enroll-options', { code });
	const er = await api('POST', '/api/vault/enroll', { code, assertion: pk.sign(eo2.body.options) });
	check('the device is trusted', er.status === 200 && er.body.ok, er);
	check('the code works once', sock({ op: 'enroll_challenge', code }).code === 'forbidden');
	const pg = await api('GET', '/api/vault');
	check('the Vault page sees a container vault with a trusted device', pg.body.stage2?.container && pg.body.stage2.passkeys === true && pg.body.secrets.length === 1, pg.body.stage2);

	console.log('using a secret');
	check('approved: true is never enough', sock({ op: 'use', name: 'smoke/token', mode: 'run', ...runReq('echo hi'), for: CHAT, approved: true }).code === 'needs_approval');
	const sha = createHash('sha256').update(VALUE).digest('hex');
	const r = approved('smoke/token', 'run', runReq('echo "value: $TOKEN"; printf %s "$TOKEN" | sha256sum; printf %s "$TOKEN" | base64 >&2; id -u'));
	check('an approved run gets the value, scrubbed from its output', r.ok && r.stdout.includes(sha) && !r.stdout.includes(VALUE) && r.stdout.includes('«secret:smoke/token»') && !r.stderr.includes(Buffer.from(VALUE).toString('base64')), r);
	check('the command runs as the build user', r.stdout?.trim().split('\n').at(-1) === String(process.getuid()), r.stdout);
	let kept;
	approved('smoke/token', 'run', runReq('true'), (x) => (kept = x));
	check('a signature cannot be replayed', sock(kept).code === 'needs_approval');
	check('a signature for one command does not run another', approved('smoke/token', 'run', runReq('echo approved'), (x) => ({ ...x, ...runReq('echo swapped') })).code === 'needs_approval');
	check('…nor the same command with another environment', approved('smoke/token', 'run', runReq('echo approved'), (x) => ({ ...x, ...runReq('echo approved', { env: { PATH: '/tmp' } }) })).code === 'needs_approval');
	const si = approved('smoke/token', 'run', runReq('cat | sha256sum', { inject: { how: 'stdin' } }));
	check('value on stdin', si.ok && si.stdout.includes(sha), si);
	const fi = approved('smoke/token', 'run', runReq('sha256sum < "$F"; stat -c %a "$F"; echo "$F"', { inject: { how: 'file', var: 'F' } }));
	check('value in a temporary file, gone afterwards', fi.ok && fi.stdout.includes(sha) && /\n600\n/.test(fi.stdout) && inBuild(['test', '-e', fi.stdout.trim().split('\n').at(-1)]).status !== 0, fi);
	const to = approved('smoke/token', 'run', runReq('sleep 41', { timeout_s: 2 }));
	check('a run past its time limit is ended', to.ok && to.timed_out === true && inBuild(['pgrep', '-f', '^sleep 41']).status === 1, to);

	console.log('changing things');
	check('grants do not exist', sock({ op: 'grant', chat: CHAT.chat, name: 'smoke/token' }).ok === false);
	check('unsigned policy change refused', sock({ op: 'meta', name: 'smoke/token', policy: 'allow' }).code === 'needs_approval');
	check('unsigned delete refused', sock({ op: 'delete', name: 'smoke/token' }).code === 'needs_approval');
	check('unsigned replace refused, also marked as a form', sock({ op: 'put', name: 'smoke/token', value: 'FAKE-other', replace: true, form: true }).code === 'needs_approval');
	check('reserved names refused', sock({ op: 'put', name: 'bitwarden/master-password', value: 'FAKE-x' }).ok === false);
	const m = await signedPage('meta', { name: 'smoke/token', file_ok: true });
	check('a signed change from the Vault page works', m.status === 200 && m.body.secret?.file_ok === true, m);
	const rp = await signedPage('put', { name: 'smoke/token', value: VALUE, replace: true });
	check('a signed replace from the Vault page works', rp.status === 200 && rp.body.replaced === true, rp);
	const fm = approved('smoke/token', 'file', { file: { ttl_min: 1 } });
	check('file mode hands over a 0600 file of the build user', fm.ok && inBuild(['stat', '-c', '%a %u', fm.path]).stdout.trim() === `600 ${process.getuid()}`, fm);

	console.log('typing into a desktop');
	const d = await api('POST', '/api/desktop', { label: 'smoke', width: 900, height: 600 });
	const did = d.body.desktop?.id;
	check('a desktop starts', Boolean(did), d);
	const X = `DISPLAY=:${did} XAUTHORITY=/run/build/build-desktops/${did}.xauth`;
	inBuild(['sh', '-c', 'printf \'<html><title>empty</title><input autofocus style="font-size:40px" oninput="document.title=this.value">\' > /tmp/t.html']);
	spawnSync('docker', ['compose', 'exec', '-d', '-u', `${process.getuid()}:${process.getgid()}`, '-e', 'HOME=/home/build', 'build', 'sh', '-c', `${X} GDK_BACKEND=x11 MOZ_ENABLE_WAYLAND=0 exec firefox-esr --new-instance --profile $(mktemp -d) file:///tmp/t.html`], { cwd: ROOT, env });
	const titles = () => inBuild(['sh', '-c', `for w in $(${X} xdotool search --name . 2>/dev/null); do ${X} xdotool getwindowname $w 2>/dev/null; done`]).stdout;
	for (let i = 0; i < 40 && !titles().includes('empty'); i++) await sleep(1000);
	await sleep(1500);
	inBuild(['sh', '-c', `${X} xdotool mousemove 200 140 click 1`]);
	const ty = approved('smoke/token', 'type', { type: { display: `:${did}`, xauthority: `/run/build/build-desktops/${did}.xauth`, delay_ms: 20 } });
	await sleep(1500);
	if (process.env.SHOT) writeFileSync(process.env.SHOT, Buffer.from(await (await fetch(`${ORIGIN}/api/desktop/${did}/shot?w=900`, { headers: { cookie } })).arrayBuffer()));
	check('the value was typed into the field', ty.ok && titles().includes(VALUE), { ty, titles: titles() });
	await api('DELETE', `/api/desktop/${did}`);

	console.log('at rest and across restarts');
	const log = admin(['log']).stdout;
	check('the audit names the chat’s uses and holds no value', /use\s+approved\s+smoke\/token/.test(log) && !log.includes(VALUE), log.slice(0, 300));
	check('no value in either volume’s files', spawnSync('docker', ['compose', 'exec', '-T', 'vault', 'sh', '-c', `grep -rl '${VALUE}' /var/lib/vault /var/lib/vault-key || echo none`], { cwd: ROOT, env, encoding: 'utf8' }).stdout.trim() === 'none');
	check('no value in the server log', !compose('logs', '--no-color').includes(VALUE));
	compose('restart', 'vault', 'build');
	for (let i = 0; i < 60; i++) { try { if ((await fetch(`${ORIGIN}/healthz`)).ok) break; } catch {} await sleep(500); }
	await sleep(2000);
	const again = approved('smoke/token', 'run', runReq('printf %s "$TOKEN" | sha256sum'));
	check('secrets and the trusted device survive a restart', again.ok && again.stdout.includes(sha), again);
	console.log('tap-only mode (opt-in)');
	const tapUse = () => sock({ op: 'use', name: 'smoke/token', mode: 'run', ...runReq('printf %s "$TOKEN" | sha256sum'), for: CHAT, approved: true });
	check('off: a tap is nothing', tapUse().code === 'needs_approval');
	appendFileSync(ENVFILE, 'VAULT_APPROVAL=tap\n');
	compose('up', '-d', '--no-build', 'vault');
	await sleep(4000);
	const tc = sock({ op: 'check', name: 'smoke/token', mode: 'run', ...runReq('true'), for: CHAT });
	check('on: the card is a plain one, and says so', tc.decision === 'ask' && !tc.challenge && /tap-only/.test(tc.reason), tc);
	const tu = tapUse();
	check('on: a tap runs it', tu.ok && tu.stdout.includes(sha), tu);
	check('on: a tap still changes nothing', sock({ op: 'meta', name: 'smoke/token', policy: 'allow', approved: true }).code === 'needs_approval');
	check('on: the page knows', (await api('GET', '/api/vault')).body.stage2?.tap === true);
	compose('stop', 'vault');
	check('a stopped vault: the page says so', (await api('GET', '/api/vault')).body.available === false);
} catch (e) {
	failed++; console.log('  FAIL (threw)', e.message, String(e.stderr || '').slice(0, 600));
} finally {
	if (failed) console.log(compose('logs', '--no-color', '--tail', '30'));
	if (!process.env.KEEP) {
		try { compose('down', '-v', '--remove-orphans'); } catch (e) { console.log('down failed:', e.message); }
		rmSync(T, { recursive: true, force: true }); rmSync(ENVFILE, { force: true });
	}
	console.log(`${failed ? 'FAIL' : 'PASS'} docker vault: ${passed} ok, ${failed} failed`);
	process.exitCode = failed ? 1 : 0;
}
