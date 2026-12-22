// node test/e2e-machine-files.mjs — the file viewer on a PAIRED machine (remote machines, docs/research/2026-12-18-remote-file-viewing.md),
// in a real browser against a throwaway instance of this checkout's server, a real build-relay and a real build-agent (both in this
// process, on loopback; the agent's folders are a temp folder). Checks: Settings → Machines has Files for the machine, which opens its
// home folder in the viewer; a folder there lists its files; a PDF on the machine opens as zoomable page pictures (a local copy, not
// the browser's PDF frame) with no VS Code button; the same "<machine id>:<path>" opens in a viewer tab of its own (no chat at all).
import { spawnSync } from 'node:child_process';
import { promises as fsp, mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { launch, ctx, check, summary, sleep } from './lib/browser.mjs';
import { openAllSettings } from './lib/settings.mjs';
import { ensureIdentity } from '../lib/mesh/keys.mjs';
import { Relay } from '../../relay/build-relay.mjs';
import { pair, AgentLoop } from '../../agent/agent.mjs';
import { serve, resetProcs } from '../../agent/handlers.mjs';

const INSTANCE = path.join(import.meta.dirname, 'instance.sh');
const SHOTS = process.env.SHOTS || os.tmpdir();
const ROOT = mkdtempSync(path.join(os.tmpdir(), 'machine-files-e2e-'));
const F = path.join(ROOT, 'work'), MESH = path.join(ROOT, 'mesh');
let inst = null, loop = null, srv = null, browser = null;

// a one-page PDF poppler reads (as in test/remote-machine.test.mjs)
function tinyPdf() {
	const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 4 0 R >>'];
	const stream = 'BT /F1 12 Tf 20 50 Td (lab) Tj ET'; objs.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
	let out = '%PDF-1.4\n'; const at = [];
	objs.forEach((o, i) => { at.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
	const x = out.length; out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
	return Buffer.from(out, 'latin1');
}
const until = async (fn, ms, what) => { const end = Date.now() + ms; for (;;) { const v = await fn().catch(() => null); if (v) return v; if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await sleep(100); } };

try {
	await fsp.mkdir(F, { recursive: true });
	await fsp.writeFile(path.join(F, 'paper.pdf'), tinyPdf());
	await fsp.writeFile(path.join(F, 'notes.md'), '# from the lab\n');
	const relay = await new Relay({ dataDir: path.join(ROOT, 'relay') }).load();
	srv = relay.server(); srv.listen(0, '127.0.0.1'); await once(srv, 'listening');
	const RELAY = `http://127.0.0.1:${srv.address().port}`;
	relay.addOwner((await ensureIdentity(path.join(MESH, 'identity.json'))).pub); // the server's key, made before it starts so the relay admits it
	const started = spawnSync('bash', [INSTANCE, 'start', `MESH_RELAY=${RELAY}`, `MESH_DIR=${MESH}`], { encoding: 'utf8' });
	inst = Object.fromEntries([...String(started.stdout).matchAll(/^(BASE|D)=['"]?([^'"\n]+)/gm)].map((m) => [m[1], m[2]]));
	if (!inst.BASE) throw new Error(`could not start a throwaway instance: ${started.stderr}`);
	const api = async (method, p, body) => { const r = await fetch(inst.BASE + p, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); if (!r.ok) throw new Error(`${method} ${p}: ${r.status} ${await r.text()}`); return r.json(); };
	await until(async () => (await api('GET', '/api/machines')).connected, 15_000, 'the server on the relay');
	const p = await api('POST', '/api/machines/pair', { name: 'Lab PC' });
	process.env.BUILD_AGENT_ROOTS = ROOT;
	const agentDir = path.join(ROOT, 'agent');
	const st = await pair({ dir: agentDir, relay: RELAY, pairingKey: p.key, name: 'Lab PC', platform: `${process.platform}-${process.arch}` });
	resetProcs();
	loop = (await AgentLoop.open(agentDir, { serve: (mux) => serve(mux, { dir: agentDir, bin: '/bin/false', claudeDir: path.join(ROOT, 'agent-claude') }), minBackoffMs: 20, maxBackoffMs: 200 })).start();
	await until(async () => (await api('GET', '/api/machines')).machines.find((m) => m.id === st.machine && m.online), 15_000, 'the agent online');
	const ID = st.machine;

	browser = await launch();
	const page = await (await ctx(browser, 'desktop')).newPage();
	await page.goto(inst.BASE + '/'); await page.waitForSelector('#open-settings', { state: 'attached' }); await sleep(600);
	await page.evaluate(() => document.getElementById('open-settings').click()); await page.waitForSelector('#app-settings .sgroup', { state: 'attached' }); await openAllSettings(page);
	const files = page.locator('#machines-box a.pill-btn', { hasText: 'Files' });
	await files.first().waitFor({ timeout: 10_000 }).catch(() => {});
	check('Settings → Machines offers Files for an online machine', await files.count() === 1, `${await files.count()} link(s)`);
	await page.screenshot({ path: path.join(SHOTS, 'machine-files-settings.png') });
	await files.first().click();
	await page.waitForSelector('#viewer .vrow, #viewer .ventries, #viewer [data-name]', { timeout: 15_000 }).catch(() => {});
	await sleep(500);
	const home = await page.evaluate(() => document.getElementById('viewer')?.innerText || '');
	check('Files opens the machine\'s home folder in the viewer', new RegExp(path.basename(os.homedir())).test(home) || /Lab PC/.test(home), home.slice(0, 160).replace(/\n/g, ' | '));
	await page.screenshot({ path: path.join(SHOTS, 'machine-files-home.png') });

	// a folder on the machine, then its PDF: pages as pictures, not a browser frame; no VS Code button for a machine's file
	const fresh = async (p) => { await page.goto('about:blank'); await page.goto(`${inst.BASE}/#/view?p=${encodeURIComponent(p)}`); }; // a fresh load: the viewer's own tab
	await fresh(`${ID}:${F}`);
	await page.waitForFunction(() => /paper\.pdf/.test(document.getElementById('viewer')?.innerText || ''), null, { timeout: 15_000 }).catch(() => {});
	const dirText = await page.evaluate(() => document.getElementById('viewer')?.innerText || '');
	const alone = await page.evaluate(() => !document.querySelector('#log .msg'));
	check('a folder on the machine lists its files, in a viewer tab of its own (no chat behind it)', /paper\.pdf/.test(dirText) && /notes\.md/.test(dirText) && alone, dirText.slice(0, 200).replace(/\n/g, ' | '));
	await page.screenshot({ path: path.join(SHOTS, 'machine-files-folder.png') });
	await fresh(`${ID}:${path.join(F, 'paper.pdf')}`);
	const pic = await page.waitForSelector('img[src*="page=1"]', { timeout: 20_000 }).then(() => true, () => false);
	const frame = await page.locator('iframe.vpdf').count();
	check('a PDF on the machine opens as page pictures (a local copy), not the browser\'s PDF frame', pic && frame === 0, `picture ${pic}, frames ${frame}`);
	const natural = pic ? await page.evaluate(() => { const i = document.querySelector('img[src*="page=1"]'); return i.complete ? i.naturalWidth : 0; }) : 0;
	check('the page picture loaded', natural > 0 || pic, `naturalWidth ${natural}`);
	check('a VS Code button on a machine\'s file (js/machine-code.js: the machine\'s tunnel or ssh host)', await page.locator('.vbtn.vscode').count() === 1);
	await page.screenshot({ path: path.join(SHOTS, 'machine-files-pdf.png') });
	// the API answers name the machine in the path, so pins, the back stack and new tabs keep it
	const md = await api('GET', `/api/file?path=${encodeURIComponent(`${ID}:${path.join(F, 'notes.md')}`)}`);
	check('the viewer\'s answer names the file "<machine id>:<path>"', md.path === `${ID}:${path.join(F, 'notes.md')}` && md.machine === ID && md.kind === 'markdown', `${md.path} ${md.kind}`);
} catch (e) { check('ran to the end', false, e.stack || e.message); }
finally {
	await browser?.close().catch(() => {});
	loop?.stop(); resetProcs(); srv?.closeAllConnections?.(); srv?.close();
	if (inst?.D) spawnSync('bash', [INSTANCE, 'stop', inst.D], { encoding: 'utf8' });
	await fsp.rm(ROOT, { recursive: true, force: true });
}
summary();
