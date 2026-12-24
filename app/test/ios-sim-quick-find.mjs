// The Quick thought search in real Mobile Safari: the iPhone Simulator on the Mac, driven by safaridriver (Ben's task board,
// 2026-12-13: "test on desktop and iOS Safari simulator"; e2e-quick-find.mjs is the Chromium version with every gesture).
// It plants a few chats, starts a THROWAWAY instance, opens the tunnel (ssh -R 3999 -L 4444), and in the simulator: opens Quick thought,
// types, samples the sheet's geometry and the list's rows every frame (no jump, no blink), opens a preview (by its contextmenu path:
// safaridriver's touches deliver only touchstart, so a real long press cannot be made here), and saves screenshots.
// Setup on the Mac, once per simulator boot: see test/ios-sim-convo-start.mjs.
//   SIM_MAC=<ssh address of the Mac> node app/test/ios-sim-quick-find.mjs [outdir]
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { check, summary, sleep, end } from './lib/browser.mjs';

const OUT = process.argv[2] || '/tmp/ios-sim-quick-find';
const SIM_MAC = process.env.SIM_MAC; // the ssh address of the Mac that runs the simulator
if (!SIM_MAC) { console.error('ios-sim-quick-find: set SIM_MAC to the ssh address of the Mac that runs the simulator'); process.exitCode = 2; throw new Error('SIM_MAC not set'); }
const HERE = import.meta.dirname, SIM = 'http://127.0.0.1:3999', WD = 'http://127.0.0.1:4444';
await fs.mkdir(OUT, { recursive: true });
const F = await fs.mkdtemp(path.join(os.tmpdir(), 'build-qfsim-'));
const P = path.join(F, 'p'), W = path.join(F, 'w'), WS = path.join(F, 'ws'), PROJ = path.join(WS, 'aviary');
const enc = (p) => p.replace(/[^a-zA-Z0-9]/g, '-');
await fs.mkdir(PROJ, { recursive: true }); await fs.mkdir(W, { recursive: true });
const tdir = path.join(P, 'projects', enc(PROJ)); await fs.mkdir(tdir, { recursive: true });
const ts = (m) => new Date(Date.now() - m * 60_000).toISOString();
async function plant(title, lines, ago = 30) {
	const id = randomUUID(), L = (o) => JSON.stringify({ sessionId: id, cwd: PROJ, uuid: randomUUID(), ...o });
	await fs.writeFile(path.join(tdir, id + '.jsonl'), [...lines.map(([who, text], i) => L({ type: who === 'u' ? 'user' : 'assistant', timestamp: ts(ago - i), message: { role: who === 'u' ? 'user' : 'assistant', content: who === 'u' ? text : [{ type: 'text', text }] } })), JSON.stringify({ type: 'custom-title', customTitle: title, sessionId: id })].join('\n') + '\n');
	return id;
}
const OUTLINE = await plant('Doc outline pane width', [['u', 'make the outline panel resizable with a grip'], ['a', 'Done: the outline pane has a width grip; the iPhone release of a drag is unchecked.']]);
for (let i = 0; i < 6; i++) await plant(`Outline notes ${i}`, [['u', `outline idea number ${i}`], ['a', `Noted outline idea ${i}.`]], 60 + i);

const inst = spawnSync(path.join(HERE, 'instance.sh'), ['start', 'OUTBOX_HOLD_MS=60000', `ACCOUNTS=personal:${P},work:${W}`, `PROJECTS_DIR=${WS}`, `RESTRICT_CWD=${F}`, `ORIGINS=${SIM}`], { encoding: 'utf8' });
const vars = Object.fromEntries((inst.stdout || '').trim().split('\n').map((l) => l.split('=')).filter((x) => x.length === 2));
if (!vars.BASE) { console.error('instance did not start', inst.stderr); await fs.rm(F, { recursive: true, force: true }); end(1); }
const tunnel = spawn('ssh', ['-N', '-o', 'ExitOnForwardFailure=yes', '-R', `3999:127.0.0.1:${vars.PORT}`, '-L', '4444:127.0.0.1:4444', SIM_MAC], { stdio: 'ignore' });
const wd = async (m, p, body) => { const r = await fetch(WD + p, { method: m, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) }); const j = await r.json(); if (j.value?.error) throw new Error(`${p}: ${j.value.message}`); return j.value; };
let sid = null;
try {
	for (let i = 0; i < 40; i++) { try { await fetch(WD + '/status'); break; } catch { await sleep(250); } }
	sid = (await wd('POST', '/session', { capabilities: { alwaysMatch: { browserName: 'safari', platformName: 'iOS', 'safari:useSimulator': true } } })).sessionId;
	const js = (body, args = []) => wd('POST', `/session/${sid}/execute/sync`, { script: body, args });
	const shot = async (name) => fs.writeFile(path.join(OUT, name), Buffer.from(await wd('GET', `/session/${sid}/screenshot`), 'base64'));
	const until = async (body, ms = 10000) => { const end2 = Date.now() + ms; for (;;) { const v = await js(body); if (v) return v; if (Date.now() > end2) return null; await sleep(150); } };
	await wd('POST', `/session/${sid}/url`, { url: SIM + '/#/quick-thought' });
	const ready = await until("return document.querySelector('.thoughtsheet .qf-wrap') ? true : null", 20000);
	check('sim: Quick thought opens with the result area (Mobile Safari)', Boolean(ready));
	await sleep(700); // the sheet's opening rise (app.css shine-rise) is over before the sampler starts
	// the sampler: geometry of the sheet, the box and the result area, and which rows are on screen, every frame
	await js(`window.__s = { geo: new Set(), sets: [] }; const tick = () => { const r = (s) => { const b = document.querySelector(s)?.getBoundingClientRect(); return b ? Math.round(b.top) + '/' + Math.round(b.height) : '-'; };
		window.__s.geo.add([r('#sheet'), r('.thoughtsheet .tbox'), r('.qf-wrap')].join(' '));
		const k = [...document.querySelectorAll('.qf-list .qf-row')].map((x) => x.dataset.key).join(',') + '|' + (document.querySelector('.qf-empty') ? 'empty' : '');
		if (window.__s.sets.at(-1) !== k) window.__s.sets.push(k); requestAnimationFrame(tick); }; requestAnimationFrame(tick); return true;`);
	const vv0 = await js('return [visualViewport.height, innerHeight]');
	// safaridriver's send-keys does not reach a textarea in the simulator: the characters go in by script, one input event each (the module's path)
	const type = async (text) => { for (const ch of text) { await js("const t = document.querySelector('.thoughtsheet textarea'); t.value += arguments[0]; t.dispatchEvent(new InputEvent('input', { bubbles: true, data: arguments[0], inputType: 'insertText' })); return true;", [ch]); await sleep(80); } };
	await type('outline');
	const got = await until(`return [...document.querySelectorAll('.qf-row .qf-name')].some((x) => x.textContent === 'Doc outline pane width') ? true : null`);
	check('sim: typing finds the chat', Boolean(got));
	await sleep(600);
	const vv1 = await js('return [visualViewport.height, innerHeight, visualViewport.offsetTop]');
	await shot('sim-results.png');
	await type(' grip');
	await sleep(1200);
	const s = await js('return { geo: [...window.__s.geo], sets: window.__s.sets }');
	console.log(`  viewport before typing ${JSON.stringify(vv0)}, after ${JSON.stringify(vv1)} (the simulator's software keyboard does not come up for a scripted focus: the keyboard case is e2e-quick-find's)`);
	// the keyboard: when it opens the sheet's bottom follows it (once); the box and the sheet's top never move
	const tops = new Set(s.geo.map((g) => g.split(' ').slice(0, 2).map((x) => x.split('/')[0]).join(' ')));
	check('sim: the sheet\'s top and the box never moved while typing', tops.size === 1, JSON.stringify(s.geo));
	check('sim: no blink: the list changed at most twice for two words (empty -> results -> results)', s.sets.length <= 3, JSON.stringify(s.sets));
	// the preview, by the contextmenu path (a long press is not possible through safaridriver)
	await js(`document.querySelector('.qf-row[data-key="c:${OUTLINE}"]').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); return true;`);
	const pk = await until("const p = document.querySelector('.qf-peek:not([hidden])'); return p && /width grip/.test(p.textContent) ? p.textContent : null");
	check('sim: the preview opens with the chat\'s last turn', Boolean(pk), pk?.slice(0, 120));
	await sleep(400); await shot('sim-peek.png');
	await js("document.querySelector('.qp-close').click(); return true;");
	check('sim: Close closes it, the text stays', Boolean(await until("return document.querySelector('.qf-peek').hidden && document.querySelector('.thoughtsheet textarea').value === 'outline grip' ? true : null", 3000)));
} catch (e) { check('sim: ran', false, e.message); }
finally {
	if (sid) await wd('DELETE', `/session/${sid}`).catch(() => {});
	tunnel.kill();
	spawnSync(path.join(HERE, 'instance.sh'), ['stop', vars.D], { stdio: 'ignore' });
	await fs.rm(F, { recursive: true, force: true });
}
summary();
