// lib/vscode.mjs: which VS Code window gets a file, and the tunnel check (fake windows, fake CLIs; nothing real is touched)
import { it as test, describe } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { mkdtempSync, writeFileSync, readFileSync, chmodSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Vscode } from '../lib/vscode.mjs';

function rig({ tunnel = 'Connected', active = 'active', unit = 'loaded' } = {}) {
	const d = mkdtempSync(path.join(tmpdir(), 'vsc-test-'));
	const log = path.join(d, 'opened.log'), sys = path.join(d, 'systemctl.log'), state = path.join(d, 'tunnel-state');
	writeFileSync(state, tunnel); writeFileSync(path.join(d, 'active'), active);
	const sh = (name, body) => { const f = path.join(d, name); writeFileSync(f, `#!/bin/sh\n${body}\n`); chmodSync(f, 0o755); return f; };
	// the remote CLI: records which window socket it was pointed at; a socket named *hang* never answers
	const cli = sh('code', `case "$VSCODE_IPC_HOOK_CLI" in *hang*) sleep 30;; esac\necho "$(basename "$VSCODE_IPC_HOOK_CLI") $*" >> ${log}`);
	const tunnelCli = sh('tunnel-code', `printf '{"tunnel":{"tunnel":"%s"}}' "$(cat ${state})"`);
	const systemctl = sh('systemctl', `echo "$*" >> ${sys}\ncase "$2" in show) echo ${unit};; is-active) cat ${d}/active;; start) echo active > ${d}/active; echo Connected > ${state};; esac`);
	const servers = [];
	const win = (id, { at } = {}) => new Promise((resolve) => {
		const sock = path.join(d, `vscode-ipc-${id}.sock`);
		const s = net.createServer((c) => c.end()); servers.push(s);
		s.listen(sock, () => resolve(sock));
	});
	const dead = (id) => writeFileSync(path.join(d, `vscode-ipc-${id}.sock`), ''); // a socket file left by a closed window
	const vs = new Vscode({ runDir: d, home: d, cli, tunnelCli, systemctl, openTimeout: 400, waitMs: 800, tunnelWaitMs: 800, poll: 50 });
	const opened = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []);
	const sysCalls = () => (existsSync(sys) ? readFileSync(sys, 'utf8').trim().split('\n') : []);
	const done = () => { for (const s of servers) s.close(); rmSync(d, { recursive: true, force: true }); };
	return { d, vs, win, dead, opened, sysCalls, done };
}
const F = '/mnt/x/app/lib/a.mjs';
// every test has its own rig (temp dir, sockets, fake CLIs), so they run side by side
describe('vscode', { concurrency: true }, () => {

test('a window on another computer is never used: the page is told to deep-link', async () => {
	const r = rig();
	try {
		await r.win('aaaaaaaa-other-mac');
		r.dead('bbbbbbbb-closed');
		const a = await r.vs.open({ real: F, line: 12 });
		assert.equal(a.ok, false);
		assert.equal(a.windows, 1, 'counts only live windows');
		assert.equal(a.tunnel, undefined, 'a connected window: no tunnel check');
		assert.ok(a.since > 0);
		assert.deepEqual(r.opened(), [], 'nothing was sent to the other computer\'s window');
	} finally { r.done(); }
});

test('the window this browser owns gets the file over IPC', async () => {
	const r = rig();
	try {
		await r.win('aaaaaaaa-other-mac');
		await r.win('cccccccc-mine');
		const a = await r.vs.open({ real: F, line: 12, win: 'cccccccc-mine' });
		assert.deepEqual(a, { ok: true, win: 'cccccccc-mine' });
		assert.deepEqual(r.opened(), [`vscode-ipc-cccccccc-mine.sock -g ${F}:12`]);
	} finally { r.done(); }
});

test('an owned window that has closed: lost, deep link instead', async () => {
	const r = rig();
	try {
		r.dead('cccccccc-mine');
		const a = await r.vs.open({ real: F, win: 'cccccccc-mine' });
		assert.equal(a.ok, false); assert.equal(a.lost, true); assert.equal(a.windows, 0);
	} finally { r.done(); }
});

test('an owned window that does not answer is given up on, not waited for', async () => {
	const r = rig();
	try {
		await r.win('hang0000-stuck');
		const t = Date.now();
		const a = await r.vs.open({ real: F, win: 'hang0000-stuck' });
		assert.equal(a.ok, false); assert.ok(Date.now() - t < 3000);
		assert.equal(a.windows, 1, 'still a window: the page deep-links to the file, it does not wait for a new one');
	} finally { r.done(); }
});

test('wait: only a window that connected after the click gets the file', async () => {
	const r = rig();
	try {
		await r.win('aaaaaaaa-other-mac');
		const first = await r.vs.open({ real: F, line: 3 });
		await new Promise((ok) => setTimeout(ok, 150)); // older than the lib's 50 ms slack
		const pending = r.vs.open({ real: F, line: 3, since: first.since + 150, wait: true });
		await new Promise((ok) => setTimeout(ok, 400));
		await r.win('dddddddd-new');
		const a = await pending;
		assert.deepEqual(a, { ok: true, win: 'dddddddd-new' });
		assert.deepEqual(r.opened(), [`vscode-ipc-dddddddd-new.sock -g ${F}:3`]);
	} finally { r.done(); }
});

test('wait gives up when no new window connects', async () => {
	const r = rig();
	try {
		const a = await r.vs.open({ real: F, since: Date.now() + 5000, wait: true });
		assert.equal(a.ok, false); assert.match(a.why, /no new VS Code window/);
	} finally { r.done(); }
});

test('watch learns the new window without opening anything', async () => {
	const r = rig();
	try {
		const since = Date.now();
		const pending = r.vs.open({ real: F, since, watch: true });
		await new Promise((ok) => setTimeout(ok, 300));
		await r.win('eeeeeeee-new');
		assert.deepEqual(await pending, { ok: true, win: 'eeeeeeee-new' });
		assert.deepEqual(r.opened(), []);
	} finally { r.done(); }
});

test('the tunnel unit is started when it is down, and the answer waits for Connected', async () => {
	const r = rig({ tunnel: 'Disconnected', active: 'inactive' });
	try {
		const a = await r.vs.open({ real: F });
		assert.equal(a.started, true); assert.equal(a.tunnel, 'Connected');
		assert.ok(r.sysCalls().includes('--user start code-tunnel.service'));
	} finally { r.done(); }
});

test('a running but disconnected tunnel is reported, never restarted', async () => {
	const r = rig({ tunnel: 'Disconnected', active: 'active' });
	try {
		const a = await r.vs.open({ real: F });
		assert.equal(a.started, false); assert.equal(a.tunnel, 'Disconnected');
		assert.ok(!r.sysCalls().some((l) => /start|restart/.test(l)));
	} finally { r.done(); }
});

test('no remote CLI on the box: says so', async () => {
	const r = rig();
	try {
		const vs = new Vscode({ runDir: r.d, home: r.d, cli: path.join(r.d, 'missing') });
		assert.match((await vs.open({ real: F })).why, /no VS Code server/);
	} finally { r.done(); }
});

test('with a window connected the tunnel is not checked, so the deep link follows the click at once', async () => {
	const r = rig({ tunnel: 'Disconnected', active: 'inactive' });
	try {
		await r.win('aaaaaaaa-other-mac');
		const t = Date.now(), a = await r.vs.open({ real: F });
		assert.equal(a.windows, 1); assert.equal(a.tunnel, undefined); assert.ok(Date.now() - t < 1000);
		assert.deepEqual(r.sysCalls(), []);
	} finally { r.done(); }
});

test('watch claims nothing when two new windows appear at once', async () => {
	const r = rig();
	try {
		const since = Date.now();
		await r.win('ffffffff-one'); await r.win('99999999-two');
		const a = await r.vs.open({ real: F, since, watch: true });
		assert.equal(a.ok, false); assert.equal(a.win, undefined);
	} finally { r.done(); }
});

test('a window that connected before the click is not new', async () => {
	const r = rig();
	try {
		await r.win('aaaaaaaa-before');
		await new Promise((ok) => setTimeout(ok, 200));
		const a = await r.vs.open({ real: F, since: Date.now(), wait: true });
		assert.equal(a.ok, false); assert.deepEqual(r.opened(), []);
	} finally { r.done(); }
});

test('a stuck owned window keeps its claim (lost only when the window is gone)', async () => {
	const r = rig();
	try {
		await r.win('hang1111-slow');
		assert.equal((await r.vs.open({ real: F, win: 'hang1111-slow' })).lost, false);
	} finally { r.done(); }
});

test('at most 4 waits at once, and a wait stops when the page goes away', async () => {
	const r = rig();
	try {
		let gone = false;
		const waits = [1, 2, 3, 4].map(() => r.vs.open({ real: F, since: Date.now(), wait: true, gone: () => gone }));
		await new Promise((ok) => setTimeout(ok, 50));
		assert.match((await r.vs.open({ real: F, since: Date.now(), wait: true })).why, /too many/);
		gone = true; const t = Date.now();
		for (const w of await Promise.all(waits)) assert.equal(w.why, 'gone');
		assert.ok(Date.now() - t < 1000);
	} finally { r.done(); }
});
});

// issue #49: no code-tunnel.service (macOS, a container, no tunnel yet): VS Code's own tunnel commands (agent/code.mjs), stubbed here
test('without the systemd unit, the tunnel is asked of VS Code itself and started when it is set up', async () => {
	const r = rig({ unit: 'not-found' }), calls = [];
	const stub = (s) => ({ status: async () => s, tunnel: async (o) => { calls.push(o.action); return { ...s, state: 'connected' }; } });
	try {
		r.vs.code = stub({ cli: null });
		assert.match((await r.vs.open({ real: F })).why, /not installed on this server .*VS Code on this server/);
		r.vs.code = stub({ cli: '/x/code', configured: false });
		assert.match((await r.vs.open({ real: F })).why, /no tunnel is set up/);
		r.vs.code = stub({ cli: '/x/code', configured: true, state: 'connected' });
		let a = await r.vs.open({ real: F }); assert.equal(a.tunnel, 'Connected'); assert.equal(a.started, false); assert.deepEqual(calls, []);
		r.vs.code = stub({ cli: '/x/code', configured: true, state: 'stopped' });
		a = await r.vs.open({ real: F }); assert.equal(a.tunnel, 'Connected'); assert.equal(a.started, true); assert.deepEqual(calls, ['start']);
		assert.ok(!r.sysCalls().some((l) => /start/.test(l)), 'systemd is never asked to start a unit it does not have');
	} finally { r.done(); }
});
