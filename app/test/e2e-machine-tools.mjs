// node test/e2e-machine-tools.mjs — a paired machine in Tools & connectors (docs/dev/remote-machines.md, "Tools and plugins") and its VS
// Code sheet, in a real browser against a throwaway instance, a real build-relay and build-agent (in this process) and the real claude
// (the SDK's own; never signed in, nothing is asked of a model) over a temp Claude folder with a marketplace of its own on disk.
import { spawnSync, execFileSync } from 'node:child_process';
import { promises as fsp, mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { launch, ctx, check, summary, sleep } from './lib/browser.mjs';
import { openAllSettings } from './lib/settings.mjs';
import { ensureIdentity } from '../lib/mesh/keys.mjs';
import { claudeBin } from '../lib/login.mjs';
import { Relay } from '../../relay/build-relay.mjs';
import { pair, AgentLoop } from '../../agent/agent.mjs';
import { serve, resetProcs } from '../../agent/handlers.mjs';

const INSTANCE = path.join(import.meta.dirname, 'instance.sh'), SHOTS = process.env.SHOTS || os.tmpdir();
const ROOT = mkdtempSync(path.join(os.tmpdir(), 'machine-tools-e2e-')), MESH = path.join(ROOT, 'mesh'), CFG = path.join(ROOT, 'claude'), MK = path.join(ROOT, 'mk');
let inst = null, loop = null, srv = null, browser = null;
const until = async (fn, ms, what) => { const end = Date.now() + ms; for (;;) { const v = await Promise.resolve().then(fn).catch(() => null); if (v) return v; if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await sleep(100); } };
const put = async (f, v) => { await fsp.mkdir(path.dirname(f), { recursive: true }); await fsp.writeFile(f, typeof v === 'string' ? v : JSON.stringify(v)); };

try {
	const relay = await new Relay({ dataDir: path.join(ROOT, 'relay') }).load();
	srv = relay.server(); srv.listen(0, '127.0.0.1'); await once(srv, 'listening');
	const RELAY = `http://127.0.0.1:${srv.address().port}`;
	relay.addOwner((await ensureIdentity(path.join(MESH, 'identity.json'))).pub);
	const started = spawnSync('bash', [INSTANCE, 'start', `MESH_RELAY=${RELAY}`, `MESH_DIR=${MESH}`], { encoding: 'utf8' });
	inst = Object.fromEntries([...String(started.stdout).matchAll(/^(BASE|D)=['"]?([^'"\n]+)/gm)].map((m) => [m[1], m[2]]));
	if (!inst.BASE) throw new Error(`could not start a throwaway instance: ${started.stderr}`);
	const api = async (method, p, body) => { const r = await fetch(inst.BASE + p, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); if (!r.ok) throw new Error(`${method} ${p}: ${r.status} ${await r.text()}`); return r.json(); };

	await put(path.join(CFG, '.claude.json'), { mcpServers: { echo: { command: process.execPath, args: [path.join(import.meta.dirname, 'fixtures-tools-echo.mjs')], env: { KEY: 'S3CRETVALUE' } }, broken: { command: '/no/such/program' } } });
	await put(path.join(MK, '.claude-plugin/marketplace.json'), { name: 'lab', owner: { name: 'x' }, plugins: [{ name: 'greeter', source: './greeter', description: 'Says hello' }] });
	await put(path.join(MK, 'greeter/.claude-plugin/plugin.json'), { name: 'greeter', version: '1.0.0', description: 'Says hello' });
	await put(path.join(MK, 'greeter/skills/hello/SKILL.md'), '---\nname: hello\ndescription: says hello\n---\nhi\n');
	await put(path.join(CFG, 'skills/lab-only/SKILL.md'), '---\nname: lab-only\ndescription: only on the lab PC\n---\nhi\n');
	const bin = claudeBin(); process.env.CLAUDE_CONFIG_DIR = CFG; process.env.VSCODE_CLI_DATA_DIR = path.join(ROOT, 'vsc'); // the agent's, set after the server started
	execFileSync(bin, ['plugin', 'marketplace', 'add', MK], { cwd: ROOT, stdio: 'ignore' });

	await until(async () => (await api('GET', '/api/machines')).connected, 15_000, 'the server on the relay');
	const p = await api('POST', '/api/machines/pair', { name: 'Lab PC' }), agentDir = path.join(ROOT, 'agent');
	const st = await pair({ dir: agentDir, relay: RELAY, pairingKey: p.key, name: 'Lab PC', platform: `${process.platform}-${process.arch}` });
	resetProcs();
	loop = (await AgentLoop.open(agentDir, { serve: (mux) => serve(mux, { dir: agentDir, bin, claudeDir: CFG }), minBackoffMs: 20, maxBackoffMs: 200 })).start();
	await until(async () => (await api('GET', '/api/machines')).machines.find((m) => m.id === st.machine && m.online), 15_000, 'the agent online');

	// before any chat ran there: the / list of a new chat on it is that machine's own (lib/commands.mjs fill), and not on this server's chats
	const lab = await api('POST', '/api/sessions', { cwd: inst.D, machine: st.machine }), t1 = Date.now(), theirs = (await api('GET', `/api/sessions/${lab.id}/commands`)).commands.map((c) => c.name);
	check("a chat that never ran lists the machine's own skills", theirs.includes('lab-only'), `${theirs.length} commands in ${Date.now() - t1} ms`);
	const here = await api('POST', '/api/sessions', { cwd: inst.D }), ours = (await api('GET', `/api/sessions/${here.id}/commands`)).commands.map((c) => c.name);
	check("a chat here has this computer's, not the machine's", ours.length > 5 && !ours.includes('lab-only'), `${ours.length} commands`);

	browser = await launch();
	const installed = async () => Object.keys(JSON.parse(await fsp.readFile(path.join(CFG, 'plugins/installed_plugins.json'), 'utf8').catch(() => '{}')).plugins || {});
	for (const kind of ['desktop', 'phone']) {
		const page = await (await ctx(browser, kind)).newPage(), errs = []; page.on('pageerror', (e) => errs.push(e.message));
		const shot = (n) => page.screenshot({ path: path.join(SHOTS, `machine-${n}-${kind}.jpg`), type: 'jpeg', quality: 75 });
		const wide = () => page.evaluate(() => document.documentElement.scrollWidth > innerWidth || (document.getElementById('sheet')?.scrollWidth || 0) > (document.getElementById('sheet')?.clientWidth || 0) + 1);
		await page.goto(inst.BASE + '/'); await page.waitForSelector('#open-settings', { state: 'attached' }); await sleep(500);
		await page.evaluate(() => document.getElementById('open-settings').click()); await page.waitForSelector('#app-settings .sgroup', { state: 'attached' }); await openAllSettings(page);
		await page.locator('#tools-summary .acct', { hasText: 'Lab PC' }).getByRole('button', { name: 'Manage' }).click();
		const sheet = page.locator('#tools-sheet'), row = (n) => sheet.locator('.tsrow', { has: page.locator('b', { hasText: new RegExp(`^${n}$`) }) }), has = async (re, ms, what) => until(async () => re.test(await sheet.innerText()), ms, what).then(() => true, () => false);
		check(`${kind}: the machine is a tab with its own servers`, await has(/broken/, 10_000) && await row('echo').count() === 1 && await sheet.locator('.tstab.on', { hasText: 'Lab PC' }).count() === 1);
		if (kind === 'desktop') {
			const t0 = Date.now(), c = await api('POST', `/api/machines/${st.machine}/tools/check`, {}); check('a check through the API ends without an error', !c.account.checkError, `${c.account.checkError} after ${Date.now() - t0} ms`);
			await sheet.getByRole('button', { name: 'Check now' }).click();
			check('Check now starts its servers there: one works, one fails', await has(/connected · 1 tool/, 60_000) && /failed/.test(await row('broken').innerText()), (await sheet.innerText()).slice(0, 700).replace(/\n/g, ' | '));
		}
		check(`${kind}: no secret on the page`, !(await page.content()).includes('S3CRETVALUE'));
		await row('echo').getByRole('switch').click(); await until(async () => await row('echo').getByRole('switch').getAttribute('aria-checked') === 'false', 8000, 'the switch').catch(() => {});
		check(`${kind}: a switch writes that machine's settings`, await until(async () => /"serverName": "echo"/.test(await fsp.readFile(path.join(CFG, 'settings.json'), 'utf8')), 8000, 'x').then(() => true, () => false)); await sleep(300);
		await row('echo').getByRole('switch').click(); await sleep(600);
		await shot('tools'); check(`${kind}: nothing wider than the screen`, !(await wide()));

		await sheet.getByRole('button', { name: 'Add plugins' }).click();
		await sheet.getByRole('searchbox').fill('greeter');
		check(`${kind}: its marketplaces' plugins are offered`, await has(/Says hello/, 60_000), (await sheet.innerText()).slice(0, 400).replace(/\n/g, ' | '));
		await shot('plugins'); check(`${kind}: the plugins sheet fits`, !(await wide()));
		await row('greeter').getByRole('button').click();
		check(`${kind}: installing marks it installed, on the machine`, await has(/installed/, 60_000) && (await until(installed, 5000, 'x')).includes('greeter@lab'));
		await sheet.getByRole('button', { name: /Tools & connectors/ }).click();
		check(`${kind}: it is listed and on, with Update and Remove`, await has(/greeter/, 10_000) && await row('greeter').getByRole('switch').getAttribute('aria-checked') === 'true' && await row('greeter').getByRole('button', { name: /Update|Remove/ }).count() === 2);
		await row('greeter').getByRole('button', { name: 'Remove greeter' }).click(); await page.locator('.confirm-body').waitFor(); await page.getByRole('button', { name: 'Remove', exact: true }).last().click();
		check(`${kind}: Remove removes it there`, await until(async () => !(await installed()).length, 30_000, 'x').then(() => true, () => false));

		await page.reload(); await page.waitForSelector('#open-settings', { state: 'attached' }); await sleep(500);
		await page.evaluate(() => document.getElementById('open-settings').click()); await page.waitForSelector('#app-settings .sgroup', { state: 'attached' }); await openAllSettings(page);
		await page.locator('#machines-box').getByRole('button', { name: 'VS Code on Lab PC' }).click();
		const vs = page.locator('#mach-code'); await until(async () => /Open with/.test(await vs.innerText()), 30_000, 'the VS Code sheet').catch(() => {});
		check(`${kind}: the VS Code sheet offers a download where VS Code is missing`, /not found there/.test(await vs.innerText()), (await vs.innerText()).slice(0, 300).replace(/\n/g, ' | '));
		await shot('vscode'); check(`${kind}: the VS Code sheet fits`, !(await wide()));
		check(`${kind}: no page errors`, !errs.length, errs.join('; ')); await page.close();
	}
} catch (e) { check('ran to the end', false, e.stack || e.message); }
finally {
	await browser?.close().catch(() => {});
	loop?.stop(); resetProcs(); srv?.closeAllConnections?.(); srv?.close();
	if (inst?.D) spawnSync('bash', [INSTANCE, 'stop', inst.D], { encoding: 'utf8' });
	await fsp.rm(ROOT, { recursive: true, force: true });
}
summary();
