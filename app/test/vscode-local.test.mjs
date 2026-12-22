// issue #49: build's own computer as machine `local` in lib/machine-code.mjs, and the tunnel name the page uses when VSCODE_TUNNEL is unset
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { MachineCode } from '../lib/machine-code.mjs';
import { setFoundTunnel, siteInfo, VSCODE_TUNNEL } from '../lib/site.mjs';

test('machine `local` needs no paired machines and is marked local', async () => {
	const d = mkdtempSync(path.join(os.tmpdir(), 'vsl-'));
	try {
		const mc = new MachineCode({ dir: d, remotes: () => null });
		const m = mc.machine('local'); assert.equal(m.local, true); assert.equal(m.online, true);
		await assert.rejects(m.call('code.nothing'), /no method/);
		assert.throws(() => mc.machine('lab-pc'), /no such machine/);
		mc.seen.set('local', { at: Date.now(), s: { cli: null, name: null, state: 'stopped', configured: false } }); // what agent/code.mjs says without VS Code
		const v = await mc.view('local'); assert.equal(v.local, true); assert.equal(v.name, 'this server'); assert.equal(v.target, null);
		await mc.set('local', { use: 'tunnel', tunnel: 'my-box' }); assert.deepEqual((await mc.view('local')).target, { kind: 'tunnel', host: 'my-box' });
	} finally { rmSync(d, { recursive: true, force: true }); }
});

test('the tunnel found on this server is the page\'s when VSCODE_TUNNEL is not set; a bad name is dropped', { skip: Boolean(VSCODE_TUNNEL) }, () => {
	setFoundTunnel('my-box'); assert.equal(siteInfo().vscodeTunnel, 'my-box');
	setFoundTunnel('no spaces allowed'); assert.equal(siteInfo().vscodeTunnel, null);
	setFoundTunnel(null); assert.equal(siteInfo().vscodeTunnel, null);
});
