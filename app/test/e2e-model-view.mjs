// 3D models in the file viewer (Ben, task board 2026-12-09: "can you add stl and step preview"; js/model-view.js, lib/vendor3d.mjs).
// On a THROWAWAY instance this script starts itself, with a planted chat whose reply names model files in a folder with spaces: a
// binary STL cube, an OBJ, a 3MF and a GLB made here, sparse files over the size limits, and a STEP (the invented bracket in
// fixtures/model/l-bracket.step, made with a CAD library for this check; M3D_STEP=<a .STEP file> names another). Checks: nothing 3D loads with the chat; each
// file opens and draws with the right triangle count, box and units; drag turns, wheel and pinch zoom, the modes switch, 0 resets;
// a one-finger swipe on the model turns it instead of closing the viewer; the size limits say so with Try anyway; the New tab view.
//   node app/test/e2e-model-view.mjs        (PLAYWRIGHT_DIR=<a checkout's app/node_modules> in a worktree). Shots: /tmp/m3d-*.png
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { launch, ctx, check, summary, waitFor, sleep, end } from './lib/browser.mjs';

const HERE = import.meta.dirname;
const F = await fs.mkdtemp(path.join(os.tmpdir(), 'build-m3dtest-'));
const P = path.join(F, 'p'), W = path.join(F, 'w'), WS = path.join(F, 'ws'), PROJ = path.join(WS, 'rig'), CAD = path.join(PROJ, 'Phase 1 CAD');
const enc = (p) => p.replace(/[^a-zA-Z0-9]/g, '-');
await fs.mkdir(CAD, { recursive: true }); await fs.mkdir(W, { recursive: true });
const tdir = path.join(P, 'projects', enc(PROJ)); await fs.mkdir(tdir, { recursive: true });

// --- sample files ---
function stlBox(x, y, z) { // binary STL, 12 triangles, 0..x, 0..y, 0..z
	const v = (i) => [i & 1 ? x : 0, i & 2 ? y : 0, i & 4 ? z : 0];
	const quads = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
	const tris = quads.flatMap(([a, b, c, d]) => [[a, b, c], [a, c, d]]);
	const buf = Buffer.alloc(84 + tris.length * 50); buf.write('test box', 0); buf.writeUInt32LE(tris.length, 80);
	tris.forEach((t, i) => { const o = 84 + i * 50 + 12; t.forEach((k, j) => v(k).forEach((c, n) => buf.writeFloatLE(c, o + j * 12 + n * 4))); });
	return buf;
}
const TET = [[0, 0, 0], [40, 0, 0], [0, 25, 0], [0, 0, 15]], TETF = [[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]];
const obj = TET.map((p) => `v ${p.join(' ')}`).join('\n') + '\n' + TETF.map((f) => `f ${f.map((i) => i + 1).join(' ')}`).join('\n') + '\n';
function zipStored(files) { // a plain stored zip (the 3MF container)
	const locals = [], cents = []; let off = 0;
	for (const [name, data] of files) {
		const n = Buffer.from(name), d = Buffer.from(data), crc = zlib.crc32(d);
		const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(d.length, 18); lh.writeUInt32LE(d.length, 22); lh.writeUInt16LE(n.length, 26);
		const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(d.length, 20); ch.writeUInt32LE(d.length, 24); ch.writeUInt16LE(n.length, 28); ch.writeUInt32LE(off, 42);
		locals.push(lh, n, d); cents.push(ch, n); off += 30 + n.length + d.length;
	}
	const cd = Buffer.concat(cents), e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(files.length, 8); e.writeUInt16LE(files.length, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16);
	return Buffer.concat([...locals, cd, e]);
}
const model3mf = `<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources><object id="1" type="model"><mesh><vertices>${TET.map((p) => `<vertex x="${p[0]}" y="${p[1]}" z="${p[2]}"/>`).join('')}</vertices><triangles>${TETF.map((f) => `<triangle v1="${f[0]}" v2="${f[1]}" v3="${f[2]}"/>`).join('')}</triangles></mesh></object></resources><build><item objectid="1"/></build></model>`;
const threemf = zipStored([
	['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>'],
	['_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>'],
	['3D/3dmodel.model', model3mf],
]);
function glbTri() { // one triangle, 2 x 1 metres
	const bin = Buffer.alloc(36); [0, 0, 0, 2, 0, 0, 0, 1, 0].forEach((c, i) => bin.writeFloatLE(c, i * 4));
	let json = JSON.stringify({ asset: { version: '2.0' }, buffers: [{ byteLength: 36 }], bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }], accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [2, 1, 0] }], meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }], nodes: [{ mesh: 0 }], scenes: [{ nodes: [0] }], scene: 0 });
	while (json.length % 4) json += ' ';
	const j = Buffer.from(json), hd = Buffer.alloc(12), jh = Buffer.alloc(8), bh = Buffer.alloc(8);
	hd.writeUInt32LE(0x46546c67, 0); hd.writeUInt32LE(2, 4); hd.writeUInt32LE(12 + 8 + j.length + 8 + bin.length, 8);
	jh.writeUInt32LE(j.length, 0); jh.writeUInt32LE(0x4e4f534a, 4); bh.writeUInt32LE(bin.length, 0); bh.writeUInt32LE(0x004e4942, 4);
	return Buffer.concat([hd, jh, j, bh, bin]);
}
const STL = path.join(CAD, 'bracket v2 (print).STL'), OBJ = path.join(CAD, 'tet part.obj'), TMF = path.join(CAD, 'tet plate.3mf'), GLB = path.join(CAD, 'tri scene.glb');
const HUGE = path.join(CAD, 'huge scan.stl'), BIGSTEP = path.join(CAD, 'big assembly.step');
await fs.writeFile(STL, stlBox(10, 20, 30)); await fs.writeFile(OBJ, obj); await fs.writeFile(TMF, threemf); await fs.writeFile(GLB, glbTri());
await fs.writeFile(HUGE, ''); await fs.truncate(HUGE, 160 << 20); await fs.writeFile(BIGSTEP, ''); await fs.truncate(BIGSTEP, 41 << 20); // sparse: only the size matters
const STEP_SRC = process.env.M3D_STEP || path.join(import.meta.dirname, 'fixtures/model/l-bracket.step');
const STEP = existsSync(STEP_SRC) ? path.join(CAD, 'mounting bracket, rev B.STEP') : null;
if (STEP) await fs.copyFile(STEP_SRC, STEP);

const ID = randomUUID(), ts = (m) => new Date(Date.now() - m * 60_000).toISOString();
const files = [STL, OBJ, TMF, GLB, HUGE, BIGSTEP, STEP].filter(Boolean);
const said = 'The models:\n\n' + files.map((f) => `- \`${f}\``).join('\n');
const L = (o) => JSON.stringify({ sessionId: ID, cwd: PROJ, uuid: randomUUID(), ...o });
await fs.writeFile(path.join(tdir, ID + '.jsonl'), [
	L({ type: 'user', timestamp: ts(3), message: { role: 'user', content: 'where are the models?' } }),
	L({ type: 'assistant', timestamp: ts(2), message: { role: 'assistant', content: [{ type: 'text', text: said }] } }),
	JSON.stringify({ type: 'custom-title', customTitle: 'Models', sessionId: ID }),
].join('\n') + '\n');

const inst = spawnSync(path.join(HERE, 'instance.sh'), ['start', `ACCOUNTS=personal:${P},work:${W}`, `PROJECTS_DIR=${WS}`, `RESTRICT_CWD=${F}`], { encoding: 'utf8' });
const vars = Object.fromEntries((inst.stdout || '').trim().split('\n').map((l) => l.split('=')).filter((x) => x.length === 2));
const BASE = vars.BASE;
if (!BASE) { console.error('instance did not start', inst.stderr); await fs.rm(F, { recursive: true, force: true }); end(1); }

const errs = [];
const browser = await launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const state = (page) => page.evaluate(() => document.querySelector('#viewer .m3d')?._state?.() || null);
const drawn = (page, timeout = 15000) => waitFor(async () => { const s = await state(page); return s && s.frames > 0 ? s : null; }, { timeout }).catch(() => null);
const dist = (s) => Math.hypot(...s.cam.map((c, i) => c - s.target[i]));
const viewerText = (page) => page.evaluate(() => document.querySelector('#viewer .view-body')?.textContent || '');
async function open(page, fp) {
	await page.keyboard.press('Escape'); await sleep(250);
	await page.click(`#log code[data-fp="${fp}"]`);
	await waitFor(() => page.evaluate(() => { const v = document.getElementById('viewer'); return v && !v.hidden && v.querySelector('.m3d') ? true : null; }), { timeout: 8000 }).catch(() => null);
}
try {
	for (const kind of ['desktop', 'phone']) {
		const c = await ctx(browser, kind); await c.addInitScript(() => localStorage.setItem('media-open', 'pane')); // the 3D view in the pane (a model clicked in the chat would open in the media overlay, js/media-overlay.js; e2e-media-overlay.mjs covers that)
		const page = await c.newPage();
		const asked = []; page.on('request', (r) => { if (/\/vendor\/3d\/|model-view\.js/.test(r.url())) asked.push(r.url()); });
		page.on('pageerror', (e) => errs.push(`${kind}: ${e.message}`));
		page.on('console', (m) => { if (m.type() === 'error' && !/favicon|401|403/.test(m.text())) errs.push(`${kind} console: ${m.text()}`); });
		await page.goto(BASE + `/#/s/${ID}`); await page.waitForSelector('#log .prose code', { timeout: 15000 }); await sleep(800);
		check(`${kind}: a chat that names models loads no 3D code`, asked.length === 0, asked.join(' '));
		const fps = await page.$$eval('#log .prose code[data-fp]', (els) => els.map((e) => e.dataset.fp));
		check(`${kind}: every model path (spaces, brackets, a comma) is a link`, files.every((f) => fps.includes(f)), JSON.stringify(fps));

		// STL: draws, readout, gestures, modes, reset
		await open(page, STL);
		let s = await drawn(page);
		check(`${kind}: the STL draws`, Boolean(s), JSON.stringify(s));
		if (s) {
			check(`${kind}: STL triangles and box`, s.tris === 12 && s.size.map(Math.round).join() === '10,20,30', JSON.stringify(s));
			const txt = await viewerText(page);
			check(`${kind}: readout says box, triangles and that STL has no units`, /10 × 20 × 30/.test(txt) && /12 triangles/.test(txt) && (kind === 'phone' || /stores no units/.test(txt)), txt.slice(0, 200));
			check(`${kind}: STL starts shaded`, s.mode === 'shaded');
			const cv = await page.$('#viewer .m3d-cv'), bb = await cv.boundingBox(), cx = bb.x + bb.width / 2, cy = bb.y + bb.height / 2;
			await page.screenshot({ path: `/tmp/m3d-stl-${kind}.png` });
			if (kind === 'desktop') {
				await page.mouse.move(cx, cy); await page.mouse.down(); await page.mouse.move(cx + 120, cy + 30, { steps: 8 }); await page.mouse.up(); await sleep(400);
				const s2 = await state(page); check('desktop: a drag turns the model', s2.cam.some((c, i) => Math.abs(c - s.cam[i]) > 1e-3) && Math.abs(dist(s2) - dist(s)) < dist(s) * 0.05);
				await page.mouse.wheel(0, -400); await sleep(500);
				const s3 = await state(page); check('desktop: the wheel zooms in', dist(s3) < dist(s2) * 0.95, `${dist(s2).toFixed(1)} -> ${dist(s3).toFixed(1)}`);
				await page.mouse.move(cx, cy); await page.mouse.down({ button: 'right' }); await page.mouse.move(cx + 80, cy, { steps: 6 }); await page.mouse.up({ button: 'right' }); await sleep(400);
				const s4 = await state(page); check('desktop: a right-drag pans', s4.target.some((c, i) => Math.abs(c - s3.target[i]) > 1e-3));
				await page.click('#viewer .m3d-b[data-m="wire"]'); await sleep(200);
				check('desktop: Wire switches the mode', (await state(page)).mode === 'wire');
				await page.screenshot({ path: '/tmp/m3d-stl-wire.png' });
				await page.focus('#viewer .view-body'); await page.keyboard.press('w'); await sleep(150);
				check('desktop: W cycles to Shaded', (await state(page)).mode === 'shaded');
				await page.keyboard.press('ArrowLeft'); await page.keyboard.press('0'); await sleep(600);
				const s5 = await state(page); check('desktop: 0 resets the view', s5.cam.every((c, i) => Math.abs(c - s.cam[i]) < 1e-2 * dist(s)) && s5.target.every((c, i) => Math.abs(c - s.target[i]) < 1e-3), JSON.stringify([s.cam, s5.cam]));
				await page.click('#viewer .m3d-b[data-m="edges"]'); await sleep(250);
				await page.screenshot({ path: '/tmp/m3d-stl-edges.png' });
			} else {
				const cdp = await page.context().newCDPSession(page);
				const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
				// one finger to the right on the model: turns it, the viewer stays open
				await touch('touchStart', [[cx - 60, cy]]); for (let i = 1; i <= 8; i++) { await touch('touchMove', [[cx - 60 + i * 20, cy]]); await sleep(16); } await touch('touchEnd', []); await sleep(500);
				const s2 = await state(page), open1 = await page.evaluate(() => !document.getElementById('viewer').hidden);
				check('phone: a one-finger swipe right on the model turns it and keeps the viewer open', open1 && s2 && s2.cam.some((c, i) => Math.abs(c - s.cam[i]) > 1e-3));
				// pinch out: zooms in
				await touch('touchStart', [[cx - 30, cy], [cx + 30, cy]]); for (let i = 1; i <= 8; i++) { await touch('touchMove', [[cx - 30 - i * 12, cy], [cx + 30 + i * 12, cy]]); await sleep(16); } await touch('touchEnd', []); await sleep(500);
				const s3 = await state(page); check('phone: a pinch zooms', s3 && dist(s3) < dist(s2) * 0.9, `${dist(s2).toFixed(1)} -> ${dist(s3)?.toFixed(1)}`);
				check('phone: the page itself did not zoom', await page.evaluate(() => (window.visualViewport?.scale || 1) < 1.02));
			}
		}
		// the other mesh formats
		for (const [fp, tris, sz, unitRe] of [[OBJ, 4, '40,25,15', /stores no units/], [TMF, 4, '40,25,15', /3MF units/], [GLB, 1, '2,1,0', / m\b|metres/]]) {
			await open(page, fp); const t = await drawn(page);
			const name = path.extname(fp).slice(1).toUpperCase();
			check(`${kind}: ${name} draws (${tris} triangles, box ${sz})`, t && t.tris === tris && t.size.map(Math.round).join() === sz, JSON.stringify(t) + ' ' + (t ? '' : (await viewerText(page)).slice(0, 200)));
			if (t && kind === 'desktop') check(`desktop: ${name} units line`, unitRe.test(await viewerText(page)), (await viewerText(page)).slice(0, 200));
		}
		// size limits
		await open(page, HUGE); await sleep(400);
		let txt = await viewerText(page);
		const lim = kind === 'phone' ? 'STL on a phone is 60 MB' : 'STL is 150 MB';
		check(`${kind}: a 160 MB STL says it is too big (${lim}), with Try anyway`, txt.includes(`Too big to preview (160 MB; the limit for ${lim})`) && Boolean(await page.$('#viewer .m3d .vbtn')), txt.slice(0, 200));
		await open(page, BIGSTEP); await sleep(400); txt = await viewerText(page);
		check(`${kind}: a 41 MB STEP says it is too big`, txt.includes(kind === 'phone' ? 'limit for STEP on a phone is 15 MB' : 'limit for STEP is 30 MB'), txt.slice(0, 200));
		if (kind === 'desktop') {
			await page.screenshot({ path: '/tmp/m3d-toobig.png' });
			// a real STEP, through OpenCascade in a worker
			if (STEP) {
				await open(page, STEP); const t0 = Date.now(); const t = await drawn(page, 60000);
				check('desktop: the STEP draws through OpenCascade', t && t.tris > 100 && t.units === 'mm' && t.mode === 'edges', JSON.stringify(t) + ' ' + (t ? '' : (await viewerText(page)).slice(0, 300)));
				console.log(`     STEP ${path.basename(STEP_SRC)}: ${t?.tris} triangles, ${t?.parts} part(s), box ${t?.size.map((x) => x.toFixed(1)).join(' x ')} mm, ${Date.now() - t0} ms`);
				await sleep(300); await page.screenshot({ path: '/tmp/m3d-step.png' });
			} else console.log('     (no STEP sample: set M3D_STEP=<file> to check one)');
			// the New tab view of a model
			const tab = await (await ctx(browser, 'desktop')).newPage(); tab.on('pageerror', (e) => errs.push(`tab: ${e.message}`));
			await tab.goto(BASE + `/#/view?p=${encodeURIComponent(STL)}`);
			check('desktop: the New tab view draws the model', Boolean(await drawn(tab)));
			await tab.close();
			// closing the viewer ends the renderer (its WebGL context is lost within the 2 s watch)
			await open(page, STL); await drawn(page);
			const cvh = await page.$('#viewer .m3d-cv');
			await page.keyboard.press('Escape'); await sleep(2600);
			check('desktop: closing the viewer releases the WebGL context', await cvh.evaluate((c) => (c.getContext('webgl2') || c.getContext('webgl'))?.isContextLost?.() === true));
		}
		await page.close();
	}
	check('no page errors', errs.length === 0, errs.join(' | '));
} catch (e) { check('ran without throwing', false, e.stack || e.message); }
finally {
	await browser.close();
	spawnSync(path.join(HERE, 'instance.sh'), ['stop', vars.D], { stdio: 'ignore' });
	await fs.rm(F, { recursive: true, force: true });
}
summary();
