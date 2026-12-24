// node app/test/e2e-viz.mjs <throwaway base> [its scratch dir] [shot dir]: the agent visualizer prototype at /viz/.
// Part 1 uses ?demo=1 (made-up agents, nothing is sent). Part 2, only with a scratch dir, starts ONE real Haiku chat that
// writes and reads a file there, and checks that the feed and the page show it (touches, tool calls, CPU/RAM from its scope).
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const BASE = process.argv[2] || 'http://127.0.0.1:3999', SCRATCH = process.argv[3] || '', SHOTS = process.argv[4] || '/tmp/e2e-viz';
mkdirSync(SHOTS, { recursive: true });
const EXE = SHELL_EXE;
const browser = await chromium.launch({ executablePath: EXE });
let failed = 0; const check = (n, ok, d = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}${d ? '  · ' + d : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const open = async (viewport, url) => {
	const ctx = await browser.newContext({ viewport, hasTouch: viewport.width < 700 }); const page = await ctx.newPage(); const errors = [];
	page.on('pageerror', (e) => errors.push(e.message)); page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
	await page.goto(BASE + url); return { ctx, page, errors };
};

// ---- demo data, desktop
{
	const { ctx, page, errors } = await open({ width: 1280, height: 800 }, '/viz/?demo=1');
	await page.waitForSelector('.char .body'); await sleep(9000);
	const n = await page.evaluate(() => ({ chars: document.querySelectorAll('.char:not(.sub)').length, subs: document.querySelectorAll('.char.sub').length, mesh: window.vizDebug(),
		faded: [...document.querySelectorAll('.char.asleep')].filter((c) => Number(c.style.opacity) < .9).length, lanes: document.querySelectorAll('.lane').length, evs: document.querySelectorAll('.lane .ev').length, kinds: new Set([...document.querySelectorAll('.lane .ev')].map((e) => e.className.match(/k-(\w+)/)?.[1])).size,
		legend: document.querySelectorAll('#legend .gl').length, names: [...document.querySelectorAll('.char .nm')].map((e) => e.textContent), sum: document.getElementById('sum').textContent,
		bodies: [...document.querySelectorAll('.char:not(.sub) .body')].map((s) => s.querySelectorAll('rect').length), trails: document.querySelectorAll('#trails path').length,
		overflow: document.documentElement.scrollWidth > innerWidth || document.documentElement.scrollHeight > innerHeight })); 
	check('demo: three awake characters, two recent ones fading, two subagents', n.chars === 5 && n.subs === 2 && n.faded === 2, JSON.stringify([n.chars, n.subs]));
	check('demo: characters are drawn from the identicon pattern and named', n.bodies.every((b) => b >= 10) && n.names.includes('Train policy v7'), n.bodies.join(','));
	// generated from live data: plumage cells in the kinds' colours, a gait class for the kind of work, and it changes over time
	const gen = () => page.evaluate(() => [...document.querySelectorAll('.char:not(.sub):not(.asleep)')].map((c) => ({ act: c.querySelector('.body').className, plume: [...c.querySelectorAll('.pl')].map((r) => r.getAttribute('class') + r.getAttribute('x') + ',' + r.getAttribute('y') + r.getAttribute('opacity')).join(' ') })));
	const g1 = await gen();
	check('demo: characters wear plumage from their recent calls and a gait for the kind of work', g1.some((c) => /pl k-\w+/.test(c.plume)) && g1.every((c) => /act-\w+/.test(c.act)), g1.map((c) => c.act.replace('body ', '') + ':' + (c.plume.match(/pl /g) || []).length).join(' '));
	check('demo: no two characters look alike', new Set(g1.map((c) => c.plume + c.act)).size === g1.length);
	const lab = () => page.evaluate(() => ({ nm: [...document.querySelectorAll('.char .nm')].filter((e) => e.offsetParent).length, on: document.body.classList.contains('labels') }));
	const l0 = await lab(); await page.keyboard.press('l'); await sleep(900); const l1 = await lab(); await page.locator('#labels').click(); await sleep(900); const l2 = await lab();
	check('names are hidden by default; L or the names button shows them', l0.nm === 0 && !l0.on && l1.nm >= 3 && l1.on && l2.nm === 0, JSON.stringify([l0, l1, l2]));
	check('demo: constellations: a centre per chat, files around them, places elsewhere among them', n.mesh.files >= 10 && n.mesh.slots.length === 5 && n.mesh.points.some((q) => q.full?.startsWith('@')), `${n.mesh.files} files, ${n.mesh.slots.length} centres`);
	// filesystem as compass: files of one folder lie in nearly the same direction from their chat, whichever chat that is
	const fsOk = await page.evaluate(() => { const d = window.vizDebug(); return { compass: d.compass, apart: d.slots.every((p, i) => d.slots.every((q, j) => i === j || Math.hypot(p.x - q.x, p.y - q.y) > 40)) }; });
	check('demo: a compass arc per project, and no two chats on top of each other', fsOk.compass.length >= 3 && fsOk.compass.includes('build-harness') && fsOk.apart, fsOk.compass.join(', '));
	const tl = await page.evaluate(() => { const t = window.vizDebug().tools; return { n: t.length, providers: [...new Set(t.map((q) => q.provider))], kinds: [...new Set(t.map((q) => q.kind))].length, placed: t.filter((q) => q.x != null).length }; });
	check('demo: a ring of tools around each chat, grouped by provider', tl.n >= 8 && tl.providers.includes('Claude Code') && tl.providers.length >= 3 && tl.kinds >= 4 && tl.placed >= 8, `${tl.n} tools from ${tl.providers.join(', ')}`);
	check('demo: file dots differ by file type', n.mesh.types.length >= 3 && n.mesh.types.includes('code'), n.mesh.types.join(', '));
	const cds = await page.evaluate(() => { const c = window.vizDebug().calls; return { n: c.length, kinds: new Set(c.map((q) => q.kind)).size, tools: new Set(c.map((q) => q.tool)).size }; });
	check('demo: every recent call is a dot of its own, by its tool', cds.n >= 15 && cds.kinds >= 4 && cds.tools >= 5, JSON.stringify(cds));
	const sh = await page.evaluate(() => { const t = window.vizDebug().tools.filter((q) => q.provider === 'Shell'); return t.map((q) => q.tool); });
	check('demo: shell commands are grouped by what they run', new Set(sh).size >= 3 && sh.some((x) => x === 'Bash:git'), [...new Set(sh)].join(', '));
	// time decides the distance from the middle: the chat idle for 140 minutes is further out than the one idle for 25, and both further than a working one
	const dist = await page.evaluate(() => { const d = window.vizDebug(), c = { x: d.w / 2, y: d.h / 2 }; return d.slots.map((q) => ({ fade: q.fade, r: Math.hypot((q.x - c.x) / d.w, (q.y - c.y) / d.h) })).sort((x, y) => y.fade - x.fade); });
	check('demo: the longer idle, the further from the middle', dist.at(-1).r > dist[0].r + .08 && dist.at(-2).r > dist[0].r + .08, /* the page is wider than tall, so two idle chats in different directions are not compared with each other */ dist.map((q) => q.fade.toFixed(2) + ':' + q.r.toFixed(2)).join(' '));
	const tr = await page.evaluate(() => { const t = window.vizDebug().tree; return { n: t.length, withFiles: t.filter((q) => q.files > 1).length, linked: t.filter((q) => q.parent).length, placed: t.every((q) => q.x != null), lib: t.find((q) => /build-harness\/app\/lib$/.test(q.key)) }; });
	check('demo: the folder tree: a node per folder, joined to its files and to its parent', tr.n >= 6 && tr.withFiles >= 3 && tr.linked >= 4 && tr.placed && tr.lib?.parent, JSON.stringify(tr));
	await page.keyboard.press('t'); const offBtn = await page.evaluate(() => document.getElementById('tree').getAttribute('aria-pressed')); await page.keyboard.press('t');
	check('demo: T switches the tree off and on', offBtn === 'false' && await page.evaluate(() => document.getElementById('tree').getAttribute('aria-pressed')) === 'true');
	{ // the density knob: [ and ] step it, fewer file points at 1 than at 5, kept in localStorage; then back to 3 for the checks below
		const dz = async (key, times) => { for (let i = 0; i < times; i++) await page.keyboard.press(key); await sleep(300); return page.evaluate(() => ({ d: window.vizDebug().density, files: window.vizDebug().points.length, kept: localStorage.getItem('viz-density'), slider: document.getElementById('density').value })); };
		const d0 = (await page.evaluate(() => window.vizDebug())).density, d1 = await dz('[', 2), d5 = await dz(']', 4), d3 = await dz('[', 2);
		check('density: 3 by default, [ and ] step it, fewer files at 1 than at 5, kept in localStorage', d0 === 3 && d1.d === 1 && d5.d === 5 && d1.files < d5.files && d1.kept === '1' && d5.kept === '5' && d5.slider === '5' && d3.d === 3, JSON.stringify([d0, d1, d5, d3]));
	}
	const rm = await page.evaluate(() => { const d = window.vizDebug(); return { hosts: [...new Set(d.tools.filter((q) => q.provider === 'Remote machines').map((q) => q.tool))], places: d.points.filter((q) => /^@(laptop\.lan|work-mac):Users\//.test(q.full || '')).length }; });
	check('demo: commands on other machines are clustered by machine, and their paths are places on the map', rm.hosts.length >= 1 && rm.hosts.every((x) => x.startsWith('Remote:')) && rm.places >= 1, JSON.stringify(rm));
	const mk = await page.evaluate(() => ({ ...window.vizDebug().marks, ctx: [...document.querySelectorAll('.char:not(.sub) .ctx:not([hidden])')].map((e) => e.className), pring: document.querySelectorAll('.char .pring').length, legendShown: getComputedStyle(document.getElementById('legend')).display !== 'none' }));
	check('demo: file marks: mixed fills, failed calls, git, and context gauges on the agents', mk.mixed >= 3 && mk.fails >= 1 && mk.git >= 3 && mk.ctx.length === 3 && mk.ctx.some((c) => /warn|bad/.test(c)) && mk.pring >= 3, JSON.stringify(mk));
	check('demo: the legend is folded away until K', !mk.legendShown && await page.evaluate(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', bubbles: true })); await new Promise((r) => setTimeout(r, 100)); const on = getComputedStyle(document.getElementById('legend')).display !== 'none'; document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', bubbles: true })); return on; }));
	{ // characters glide: sampled every 100 ms, no step is a jump, and they are where the page says they are
		const steps = await page.evaluate(async () => { const out = []; let prev = null; for (let i = 0; i < 30; i++) { const now = window.vizDebug().chars.filter((q) => q.key.startsWith('a:')); if (prev) for (const q of now) { const p0 = prev.find((x) => x.key === q.key); if (p0) out.push(Math.hypot(q.x - p0.x, q.y - p0.y)); } prev = now; await new Promise((r) => setTimeout(r, 100)); } return { max: Math.max(...out), moved: out.filter((d) => d > .2).length, n: out.length }; });
		check('demo: characters glide, with no jumps between frames', steps.max < 30 && steps.n > 50, JSON.stringify(steps));
	}
	{ const s1 = await page.evaluate(() => ({ k: window.vizDebug().satScale, r: Math.max(...window.vizDebug().satR) })); await page.locator('#sats').fill('4'); await sleep(400); const s2 = await page.evaluate(() => ({ k: window.vizDebug().satScale, r: Math.max(...window.vizDebug().satR), kept: localStorage.getItem('viz-sats') })); await page.locator('#sats').fill('1.8'); await sleep(200);
		check('demo: the satellites slider makes the process satellites larger', s1.k === 1.8 && s2.k === 4 && s2.r > s1.r * 1.6 && s2.kept === '4', JSON.stringify([s1, s2])); }
	{ const q0 = await page.evaluate(() => ({ ...window.vizDebug().quality, lite: document.body.classList.contains('lite'), dpr: devicePixelRatio, w: document.getElementById('mesh').clientWidth })); const p2 = await page.context().newPage(); await p2.goto(page.url() + (page.url().includes('?') ? '&' : '?') + 'q=2'); await sleep(2500); const q2 = await p2.evaluate(() => ({ ...window.vizDebug().quality, lite: document.body.classList.contains('lite'), w: document.getElementById('mesh').clientWidth })); await p2.close();
		check('quality: full resolution while frames keep up; ?q=2 draws at 1x without the shadows', q0.lvl === 0 && !q0.lite && Math.abs(q0.canvas - q0.w * Math.min(2, q0.dpr)) <= 2 && q2.lvl === 2 && q2.lite && Math.abs(q2.canvas - q2.w) <= 2, JSON.stringify([q0, q2])); }
	{ const p3 = await page.context().browser().newPage({ reducedMotion: 'reduce', viewport: { width: 1200, height: 800 } }); await p3.goto(page.url()); await sleep(3000);
		const mv = await p3.evaluate(async () => { const pos = () => window.vizDebug().points?.map((q) => q.x + ',' + q.y).join(';') ?? JSON.stringify(window.vizDebug().satR); const sat = () => JSON.stringify([...document.querySelectorAll('.char')].map((c) => c.style.transform)); const d0 = window.vizDebug(); const a = pos(); await new Promise((r) => setTimeout(r, 400)); const b = pos(); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', bubbles: true })); const off = window.vizDebug().motion, cls = document.body.classList.contains('still'); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', bubbles: true })); return { on: d0.motion, moved: a !== b, parts: d0.parts, off, cls, back: window.vizDebug().motion }; }); await p3.close();
		check('motion: the map moves even when the system asks for reduced motion; M stills it and brings it back', mv.on && mv.moved && mv.parts > 0 && mv.off === false && mv.cls && mv.back, JSON.stringify(mv)); }
	{ const hb = await page.evaluate(async () => { const d1 = window.vizDebug(); const el = document.getElementById('sats'); el.value = '3.6'; el.dispatchEvent(new Event('input', { bubbles: true })); const r2 = window.vizDebug().fileR; el.value = '1.8'; el.dispatchEvent(new Event('input', { bubbles: true })); await new Promise((r) => setTimeout(r, 1500)); const d2 = window.vizDebug(); return { n: d1.hubs.length, many: d1.hubs.filter((h) => h.n > 1).length, ok: d1.hubs.every((h) => h.near > 5 && h.far <= h.spread * 1.9 + 1), r1: d1.fileR, r2, still: d1.hubs.every((h) => { const q = d2.hubs.find((x) => x.key === h.key); return !q || Math.hypot(q.x - h.x, q.y - h.y) < 40; }), files: d1.files, held: d1.hubs.reduce((n, h) => n + h.n, 0) }; });
		check('demo: each folder is one node with its files spread around it, and the size slider scales the file dots', hb.n >= 3 && hb.many >= 2 && hb.ok && hb.held === hb.files && hb.r2 > hb.r1 * 1.9 && hb.still, JSON.stringify(hb)); }
	{ const net = await page.evaluate(async () => { let beads = 0; for (let i = 0; i < 40 && !beads; i++) { beads = window.vizDebug().beads; await new Promise((r) => setTimeout(r, 100)); } const d = window.vizDebug(); return { ends: d.ends.map((e) => e.name + (e.lan ? ' (lan)' : '') + ':' + e.users + '/' + e.flows), beads, top: d.ends.every((e) => e.y < 60), sum: document.getElementById('sum').textContent }; });
		check('demo: the internet band: one node per far end, a flow from each chat using it, beads when bytes move', net.ends.length >= 4 && net.ends.some((x) => /^Anthropic API:3\/3$/.test(x)) && net.ends.some((x) => /\(lan\)/.test(x)) && net.beads > 0 && net.top && /\d+ far ends/.test(net.sum), JSON.stringify(net));
	{ // hover highlighting: what is joined to the thing under the pointer stands out, the rest steps back
		const b0 = await page.locator('.char:not(.sub) .body').first().boundingBox(); await page.mouse.move(b0.x + b0.width / 2, b0.y + b0.height / 2); await sleep(350);
		const hA = await page.evaluate(() => ({ hl: window.vizDebug().hl, chars: document.querySelectorAll('.char:not(.sub)').length, files: window.vizDebug().files }));
		const fp = await page.evaluate(() => { const d = window.vizDebug(), b = document.getElementById('mesh').getBoundingClientRect(), q = d.points.find((x) => /board\.mjs$/.test(x.full)) || d.points[0]; return { x: b.left + d.view.x + q.x * d.view.z, y: b.top + d.view.y + q.y * d.view.z }; });
		await page.mouse.move(fp.x, fp.y); await sleep(350); const hF = await page.evaluate(() => window.vizDebug().hl);
		await page.mouse.move(700, 880); await sleep(350); const hN = await page.evaluate(() => ({ hl: window.vizDebug().hl, dim: document.querySelectorAll('.char.dim').length }));
		check('hover: a chat lights its own files and dims the other chats; a file lights the chats that touched it; nothing hovered, nothing dimmed', hA.hl && hA.hl.agents.length === 1 && hA.hl.files >= 3 && hA.hl.files < hA.files && hA.hl.dim >= 2 && hF && hF.files === 1 && hF.agents.length >= 1 && !hN.hl && hN.dim === 0, JSON.stringify({ hA, hF, hN }));
	}
	{ // the history slider: older work from every chat joins the map, fainter with age, and leaves again
		const h0 = await page.evaluate(() => ({ ...window.vizDebug().history, files: window.vizDebug().files }));
		await page.evaluate(() => { const el = document.getElementById('hist'); el.value = '5'; el.dispatchEvent(new Event('input', { bubbles: true })); }); await sleep(2600);
		const h5 = await page.evaluate(() => { const d = window.vizDebug(), old = d.points.find((q) => /trading-bot\/README\.md$/.test(q.full)), b = document.getElementById('mesh').getBoundingClientRect(); return { ...d.history, files: d.files, label: document.getElementById('histl').textContent, sum: document.getElementById('sum').textContent, kept: localStorage.getItem('viz-hist'), old: old && { x: b.left + d.view.x + old.x * d.view.z, y: b.top + d.view.y + old.y * d.view.z } }; });
		let tipH = '', panH = null; if (h5.old) { await page.mouse.move(h5.old.x, h5.old.y); await sleep(250); tipH = await page.evaluate(() => document.getElementById('tip').innerText.replace(/\n/g, ' / ')); await page.mouse.click(h5.old.x, h5.old.y); await sleep(300); panH = await page.evaluate(() => document.getElementById('panel').innerText.replace(/\n/g, ' / ').slice(0, 300)); await page.keyboard.press('Escape'); await sleep(150); }
		await page.evaluate(() => { const el = document.getElementById('hist'); el.value = '2'; el.dispatchEvent(new Event('input', { bubbles: true })); }); await sleep(2600);
		const h2 = await page.evaluate(() => ({ ...window.vizDebug().history, files: window.vizDebug().files }));
		await page.evaluate(() => { const el = document.getElementById('hist'); el.value = '1'; el.dispatchEvent(new Event('input', { bubbles: true })); }); await sleep(2600);
		const h1 = await page.evaluate(() => ({ ...window.vizDebug().history, files: window.vizDebug().files }));
		check('history: the slider adds older files from every chat, fainter with age, a shorter window fewer, and six hours none', h0.idx === 1 && h0.shown === 0 && h5.label === 'all time' && h5.shown >= 12 && h5.files > h0.files + 10 && Math.min(...h5.fades) >= .2 && Math.min(...h5.fades) < .5 && Math.max(...h5.fades) > Math.min(...h5.fades) && h5.kept === '5' && /files from 5 chats, all time/.test(h5.sum) && h2.shown > 0 && h2.shown < h5.shown && h1.shown === 0 && Math.abs(h1.files - h0.files) <= 6, JSON.stringify({ h0: [h0.shown, h0.files], h5: [h5.shown, h5.files, h5.sum.slice(-60)], h2: [h2.shown, h2.files], h1: [h1.shown, h1.files] }));
		check('history: an old file says how much work it got and which chats did it, on hover and in its panel', /all time: \d+ calls/.test(tipH) && /Backtest the strategy|Sidebar search|Terminal in build|Replay buffer|Voice bar/.test(tipH) && panH && /All time/i.test(panH), JSON.stringify({ tipH: tipH.slice(0, 200), panH }));
	}
	{ // network calls: dots at their sites, links that open in a new tab, a failed call marks its site, history is kept
		const nv = await page.evaluate(() => { const n = window.vizDebug().net, b = document.getElementById('mesh').getBoundingClientRect(), v = window.vizDebug().view; const at = (q) => ({ x: b.left + v.x + q.x * v.z, y: b.top + v.y + q.y * v.z }); const dot = n.dots.find((q) => /docs\.anthropic\.com\/en\/api/.test(q.url || '')), site = n.sites.find((q) => q.name === 'GitHub'); return { dots: n.dots.length, sites: n.sites.map((q) => q.name + ':' + q.calls + (q.fails ? '!' : '')), bad: n.sites.find((q) => q.name === 'api.example.com'), hist: n.sites.every((q) => q.hist > 0), dot: dot && { ...at(dot), url: dot.url }, site: site && at(site) }; });
		const pv = await page.evaluate(() => { const v = window.vizDebug(); return { far: v.points.filter((q) => q.full[0] === '@').map((q) => q.full + '=' + q.type), compass: v.compass, only: v.net.sites.filter((q) => q.only).map((q) => q.name) }; });
		check('places: the web is a region of the map (globes, one arc per company) and other machines another (screens); the band holds live connections only', pv.far.filter((x) => x.startsWith('@web:')).every((x) => x.endsWith('=web')) && pv.far.filter((x) => !x.startsWith('@web:')).every((x) => x.endsWith('=away')) && pv.far.some((x) => x.startsWith('@web:mail.google.com')) && pv.compass.includes('Google@web') && pv.compass.some((g) => g.endsWith('@far')) && pv.only.length === 0, JSON.stringify(pv));
		// the links are real: the test never loads one, it records what the page asks the browser to open
		let popped = null; if (nv.dot) { await page.evaluate(() => { window.__opened = []; window.open = (...a) => { window.__opened.push(a); return null; }; }); await page.mouse.move(nv.dot.x, nv.dot.y); await sleep(200); const tipT = await page.evaluate(() => document.getElementById('tip').innerText); await page.mouse.click(nv.dot.x, nv.dot.y); await sleep(150); popped = { opened: await page.evaluate(() => window.__opened), tip: tipT.replace(/\n/g, ' / ').slice(0, 120) }; }
		check('network: hovering a call dot names the link, clicking opens it in a new tab', popped && /docs\.anthropic\.com\/en\/api/.test(popped.tip) && popped.opened.length === 1 && popped.opened[0][0] === nv.dot.url && popped.opened[0][1] === '_blank' && /noopener/.test(popped.opened[0][2]), JSON.stringify(popped));
		let pl = null; if (nv.site) { await page.mouse.click(nv.site.x, nv.site.y); await sleep(300); pl = await page.evaluate(() => { const P = document.getElementById('panel'); return { shown: !P.hidden, title: P.querySelector('h2')?.textContent, links: [...P.querySelectorAll('a.lk')].map((a) => a.getAttribute('href') + '|' + a.target + '|' + a.rel), text: P.innerText.slice(0, 200) }; }); await page.keyboard.press('Escape'); await sleep(150); }
		{ const old = await page.evaluate(async () => { const n = window.vizDebug().net, q = n.sites.find((x) => x.name === 'old.example.org'), at = n.sites.find((x) => x.name === 'Atlassian'), gh = n.sites.find((x) => x.name === 'GitHub'), b = document.getElementById('mesh').getBoundingClientRect(), v = window.vizDebug().view; return { q, at, gh, x: q && b.left + v.x + q.x * v.z, y: q && b.top + v.y + q.y * v.z }; });
			let op = null; if (old.q) { await page.mouse.click(old.x, old.y); await sleep(300); op = await page.evaluate(() => { const P = document.getElementById('panel'); return { title: P.querySelector('h2')?.textContent, text: P.innerText.replace(/\n/g, ' / ').slice(0, 260), links: [...P.querySelectorAll('a.lk')].map((a) => a.getAttribute('href')) }; }); await page.keyboard.press('Escape'); await sleep(150); }
			const sp = await page.evaluate(() => { const v = window.vizDebug(), q = v.points.find((x) => x.full === '@web:old.example.org'), b = document.getElementById('mesh').getBoundingClientRect(); return q && { type: q.type, heat: q.heat, x: b.left + v.view.x + q.x * v.view.z, y: b.top + v.view.y + q.y * v.view.z }; });
			let spP = null; if (sp) { await page.evaluate(() => select('p:@web:old.example.org')); /* a character may stand on it: open its panel directly */ await sleep(300); spP = await page.evaluate(() => { const P = document.getElementById('panel'); return { title: P.querySelector('h2')?.textContent, text: P.innerText.replace(/\n/g, ' / ').slice(0, 300), links: [...P.querySelectorAll('a.lk')].map((a) => a.getAttribute('href')) }; }); await page.keyboard.press('Escape'); await sleep(150); }
			check('network: sites from all time are faint web places on the map, with their totals and links', sp && sp.type === 'web' && sp.heat < .2 && spP && spP.title === 'old.example.org' && /All time/i.test(spP.text) && /12 calls/.test(spP.text) && spP.links.includes('https://old.example.org/pricing'), JSON.stringify({ sp, spP })); }
		check('network: clicking a site opens its panel: traffic, who uses it, and its links for a new tab', pl && pl.shown && pl.title === 'GitHub' && pl.links.some((l) => /^https:\/\/github\.com\/example\/build-harness\/pull\/12\|_blank\|noopener/.test(l)) && /Traffic/i.test(pl.text), JSON.stringify(pl));
	}
		const en = await page.evaluate(() => { const b = document.getElementById('mesh').getBoundingClientRect(), e = window.vizDebug().ends.find((q) => q.name === 'Anthropic API'); return { x: b.left + e.x, y: b.top + e.y }; });
		await page.mouse.move(en.x, en.y); await sleep(200); const tipE = await page.evaluate(() => document.getElementById('tip').hidden ? '' : document.getElementById('tip').innerText); await page.mouse.move(3, 300);
		check('hover a far end: its name, addresses and who is connected', /Anthropic API/.test(tipE) && /160\.79\.104\.10/.test(tipE) && /connection/.test(tipE), tipE.replace(/\n/g, ' / ').slice(0, 140)); }
	check('demo: an idle chat has a smaller constellation; files two chats share are marked', Math.min(...n.mesh.slots.map((q) => q.R)) < Math.max(...n.mesh.slots.map((q) => q.R)) * .85 && n.mesh.shared > 0, `${n.mesh.shared} shared`);
	{ // a busy process throws its own sparks: green particles start at a satellite, not at the agent's centre
		const g = await page.evaluate(async () => { const seen = []; for (let i = 0; i < 120 && !seen.length; i++) { await new Promise((r) => setTimeout(r, 150)); const d = window.vizDebug(); if (d.green) seen.push(d.green); } return seen[0] || 0; });
		check('demo: a busy process throws its own sparks', g > 0, g + ' green sparks');
	}
	check('demo: child processes ride around their agents', n.mesh.sats >= 3, n.mesh.sats + ' satellites');
	check('demo: CPU sparks fly and tool calls run as pulses', n.mesh.parts > 0 && n.mesh.launched > 0, `${n.mesh.parts} particles, ${n.mesh.launched} pulses`);
	check('demo: a lane per awake agent and per subagent, with tool calls of several kinds', n.lanes === 5 && n.evs >= 6 && n.kinds >= 3, `${n.evs} calls, ${n.kinds} kinds`);
	check('demo: legend names the kinds by colour', n.legend === 10, String(n.legend));
	check('demo: summary line and trails', /3 awake · 2 recent/.test(n.sum) && n.trails > 0, n.sum);
	check('demo: page does not scroll', !n.overflow);
	check('demo: every file vertex is inside the map', n.mesh.points.every((q) => q.x >= -30 && q.x <= n.mesh.w + 30 && q.y >= -30 && q.y <= n.mesh.h + 30));
	// movement: characters change place over time
	const where = () => page.evaluate(() => window.vizDebug().points.map((q) => Math.round(q.x) + ',' + Math.round(q.y)).join('|'));
	const w1 = await where(); await sleep(6500); const w2 = await where();
	check('demo: files move as calls arrive', w1 !== w2);
	const g2 = await gen();
	check('demo: the characters themselves change with the work', JSON.stringify(g1) !== JSON.stringify(g2));
	await page.screenshot({ path: SHOTS + '/demo-desktop.png' });
	// zoom: the wheel zooms about the pointer, the characters' layer follows, 0 puts it back
	{
		const st = await page.locator('#stage').boundingBox(); await page.mouse.move(st.x + st.width * .3, st.y + st.height * .4); await page.mouse.wheel(0, -600); await sleep(300);
		const z1 = await page.evaluate(() => ({ v: window.vizDebug().view, tf: document.getElementById('chars').style.transform, btn: !document.getElementById('zoomout').hidden }));
		await page.keyboard.press('0'); await sleep(200);
		const z2 = await page.evaluate(() => window.vizDebug().view.z);
		check('zoom: the wheel zooms in about the pointer, 0 resets', z1.v.z > 1.5 && z1.v.x < 0 && /scale\(/.test(z1.tf) && z1.btn && z2 === 1, JSON.stringify(z1.v));
	}
	// hover: character, tile, lane event
	const tip = async (sel) => { const el = page.locator(sel).first(); const b = await el.boundingBox(); await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await sleep(150); return page.evaluate(() => document.getElementById('tip').hidden ? null : document.getElementById('tip').innerText); };
	const t1 = await tip('.char:not(.sub) .body'); check('hover a character: title, state, cpu and ram', /cpu .*ram/.test(t1 || ''), (t1 || '').replace(/\n/g, ' / ').slice(0, 110));
	{ const cp = await page.evaluate(() => { const d = window.vizDebug(); return { n: d.captions, tip: document.querySelector('#tip .tcap')?.textContent || '', hubs: d.hubCaps }; });
		const lib = cp.hubs.find((q) => /app\/lib$/.test(q.key));
		check('captions: a chat\'s tooltip leads with what it is doing; folders and files carry each chat\'s line', cp.n === 3 && /folder nodes|echo guard|policy v7/.test(cp.tip) && lib && lib.caps.some((x) => /Reading how chats|Tuning the echo check/.test(x)) && cp.hubs.some((q) => q.files.some((x) => /Checked how cards|Loosened the echo|feed route/.test(x))), JSON.stringify({ n: cp.n, tip: cp.tip, lib })); }
	const t3 = await tip('.lane .ev'); check('hover a tool call on a lane: kind and tool', /(edit|write|read|search|command|web|plan) · \w+/.test(t3 || ''), (t3 || '').replace(/\n/g, ' / ').slice(0, 90));
	await page.mouse.move(2, 2);
	// click: a lane opens the agent's panel; Esc closes; a tile opens the file's
	await page.locator('.lane .who').first().click(); await sleep(300);
	const p1 = await page.evaluate(() => ({ shown: !document.getElementById('panel').hidden, text: document.getElementById('panel').innerText, chat: document.querySelector('#panel a.go')?.getAttribute('href'), sel: document.querySelectorAll('.char.sel').length }));
	check('a chat\'s panel lists the links its calls reached', await page.evaluate(() => [...document.querySelectorAll('#panel a.lk')].length >= 3 && /Links/i.test(document.getElementById('panel').innerText)));
	check('click a lane: panel with CPU, RAM, tool calls, files and a link to the chat', p1.shown && /CPU/.test(p1.text) && /RAM/.test(p1.text) && /TOOL CALLS/i.test(p1.text) && /^\/#\/s\//.test(p1.chat || '') && p1.sel === 1, p1.chat);
	check('panel shows what the agent is thinking, its subtasks and its subagents', /THINKING/i.test(p1.text) && /SUBTASKS \(\d of \d done\)/i.test(p1.text) && /SUBAGENTS/i.test(p1.text), (p1.text.match(/SUBTASKS[^\n]*/i) || [''])[0]);
	// subtasks and subagents on the map and the lanes
	const sb = await page.evaluate(() => ({ pips: [...document.querySelectorAll('.char:not(.sub):not(.asleep) .pips')].map((p) => p.querySelectorAll('.pip').length), now: document.querySelectorAll('.char .pip.in_progress').length, subNames: [...document.querySelectorAll('.char.sub .nm')].map((e) => e.textContent), tethers: document.querySelectorAll('#trails .tether').length, sublanes: [...document.querySelectorAll('.lane.sublane .wn')].map((e) => e.textContent), subEvs: document.querySelectorAll('.lane.sublane .ev').length }));
	check('subtasks: pips under each character, one in progress', sb.pips.every((n) => n >= 4) && sb.now >= 2, JSON.stringify(sb.pips));
	check('subagents: named by their task, tethered to their chat, with a lane of their own calls', sb.subNames.includes('Review the diff') && sb.tethers === 2 && sb.sublanes.length === 2 && sb.subEvs > 0, JSON.stringify(sb.sublanes) + ' ' + sb.subEvs + ' calls');
	await page.locator('.lane.sublane .who').first().click(); await sleep(300);
	const p3 = await page.evaluate(() => document.getElementById('panel').innerText);
	check('click a subagent: its task in full, its subtasks and calls', /ITS TASK/i.test(p3) && /Run the unit tests yourself/.test(p3) && /SUBTASKS/i.test(p3) && /TOOL CALLS/i.test(p3));
	await page.screenshot({ path: SHOTS + '/demo-panel.png' });
	await page.keyboard.press('Escape'); await sleep(200);
	check('Esc closes the panel', await page.evaluate(() => document.getElementById('panel').hidden));
	// a file vertex away from every character: hover names it, a click opens its panel
	const spot = await page.evaluate(() => { const st = document.getElementById('mesh').getBoundingClientRect(), cs = [...document.querySelectorAll('.char .in')].map((c) => c.getBoundingClientRect()); const dbg = window.vizDebug(), near = [...dbg.tools, ...dbg.calls].filter((q) => q.x != null); const free = dbg.points.filter((q) => !q.dir && q.full && q.full[0] !== '@' && near.every((o) => Math.hypot(o.x - q.x, o.y - q.y) > 16)).map((q) => ({ x: st.left + q.x, y: st.top + q.y })).filter((q) => cs.every((r) => q.x < r.left - 12 || q.x > r.right + 12 || q.y < r.top - 12 || q.y > r.bottom + 12)); return free[0]; });
	await page.mouse.move(spot.x, spot.y); await sleep(200);
	const t2 = await page.evaluate(() => document.getElementById('tip').hidden ? null : document.getElementById('tip').innerText);
	check('hover a file on the mesh: its path and who touched it', /\/mnt\/|\/home\/|\/tmp\//.test(t2 || ''), (t2 || '').replace(/\n/g, ' / ').slice(0, 110));
	await page.mouse.click(spot.x, spot.y); await sleep(300);
	const p2 = await page.evaluate(() => ({ shown: !document.getElementById('panel').hidden, text: document.getElementById('panel').innerText, href: document.querySelector('#panel a.go')?.getAttribute('href') }));
	check('click a file: who touched it and a link to the file viewer', p2.shown && /TOUCHED BY/i.test(p2.text) && /^\/#\/view\?p=%2F/.test(p2.href || ''), p2.href);
	check('nothing failed to draw (desktop)', await page.evaluate(() => !window.vizError && !document.getElementById('sum').classList.contains('off')));
	check('no page errors (desktop)', errors.length === 0, errors.join(' | ').slice(0, 300));
	await ctx.close();
}
// ---- demo data, phone
{
	const { ctx, page, errors } = await open({ width: 390, height: 780 }, '/viz/?demo=1');
	await page.waitForSelector('.char .body'); await sleep(5000);
	const n = await page.evaluate(() => ({ chars: document.querySelectorAll('.char:not(.sub)').length, tiles: window.vizDebug().files, overflow: document.documentElement.scrollWidth > innerWidth, stage: document.getElementById('stage').clientHeight }));
	check('phone: map, characters, no sideways scroll', n.chars === 5 && n.tiles >= 6 && !n.overflow && n.stage > 250, JSON.stringify(n));
	await page.locator('.char:not(.sub) .in').first().tap({ force: true }); await sleep(300);
	const box = await page.locator('#panel').boundingBox();
	check('phone: tapping a character opens a bottom sheet', box && box.y > 200 && Math.abs(box.y + box.height - 780) < 2, JSON.stringify(box));
	await page.screenshot({ path: SHOTS + '/demo-phone.png' });
	check('no page errors (phone)', errors.length === 0, errors.join(' | ').slice(0, 300));
	await ctx.close();
}
// ---- a window too small for the map, and none at all: nothing throws
for (const vp of [{ width: 200, height: 160 }, { width: 390, height: 300 }, { width: 1280, height: 150 }]) {
	const { ctx, page, errors } = await open(vp, '/viz/?demo=1');
	await page.waitForSelector('.char .body', { state: 'attached' }); await sleep(4500);
	const bad = await page.evaluate(() => window.vizError || (document.getElementById('sum').classList.contains('off') ? document.getElementById('sum').textContent : ''));
	check(`tiny window ${vp.width}x${vp.height}: still draws`, !bad && errors.length === 0, String(bad || errors.join(' | ')).slice(0, 200));
	await ctx.close();
}
// ---- the real feed
{
	const { ctx, page, errors } = await open({ width: 1280, height: 800 }, '/viz/');
	await sleep(1500);
	const st = await page.evaluate(() => ({ off: document.getElementById('sum').classList.contains('off'), host: document.querySelectorAll('#host .meter').length }));
	check('live: connected, host meters shown', !st.off && st.host === 2);
	if (SCRATCH) {
		const J = { 'content-type': 'application/json', origin: BASE };
		const r = await (await fetch(BASE + '/api/sessions', { method: 'POST', headers: J, body: JSON.stringify({ cwd: SCRATCH }) })).json();
		const id = r.id; console.log('     session', id);
		await fetch(`${BASE}/api/sessions/${id}/messages`, { method: 'POST', headers: J, body: JSON.stringify({ text: 'Use the Write tool to create the file viz-note.txt in the current folder containing the word hello. Then use the Read tool to read it back. Before anything else, record your plan as tasks (TaskCreate or TodoWrite: write the file, read it back, sleep). Then run the shell command `sleep 6`. Then reply with the single word done.' }) });
		let a = null, sawOpen = false, sawCpu = false, peak = null, sawKids = null;
		for (let i = 0; i < 90; i++) {
			await sleep(1000);
			const d = await (await fetch(BASE + '/api/viz')).json(); a = d.agents.find((x) => x.id === id) || a;
			const now = d.agents.find((x) => x.id === id);
			if (now?.calls.some((c) => c.open)) sawOpen = true;
			if (now?.kids?.some((k) => /sleep/.test(k.cmd))) sawKids = now.kids.filter((k) => /sleep/.test(k.cmd)).map((k) => ({ name: k.name, depth: k.depth, rss: k.rss }));
			if (now && now.cpu != null && now.ram > 0) { sawCpu = true; peak = { cpu: now.cpu, ram: now.ram }; }
			if (now && !now.working && now.calls.length >= 3) break;
		}
		check('live: the chat is in the feed with its tool calls', a && a.calls.length >= 3, a ? a.calls.map((c) => `${c.kind}:${c.tool}`).join(' ') : 'not listed');
		const kinds = new Set((a?.calls || []).map((c) => c.kind));
		check('live: write, read and command are told apart', kinds.has('write') && kinds.has('read') && kinds.has('command'), [...kinds].join(','));
		check('live: the file it wrote and read is a touch', a?.touches.some((t) => t.path === SCRATCH + '/viz-note.txt' && t.op === 'write') && a?.touches.some((t) => t.path === SCRATCH + '/viz-note.txt' && t.op === 'read'), (a?.touches || []).map((t) => t.op + ' ' + t.path).join(', ').slice(0, 200));
		check('live: a running call was seen open', sawOpen);
		check('live: its child processes were listed while the command ran', sawKids, JSON.stringify(sawKids));
		check('live: its subtasks are in the feed', (a?.plan || []).length >= 1, JSON.stringify((a?.plan || []).map((t) => t.status)));
		check('live: CPU and RAM from the chat\'s systemd scope', sawCpu, JSON.stringify(peak));
		check('live: tools\' CPU share, disk and network are reported', a && a.io && a.net && a.cpuTools != null, JSON.stringify(a && { tools: a.cpuTools, io: a.io, net: a.net, procs: a.procs }));
		await sleep(2500);
		const pg = await page.evaluate((id) => ({ chars: document.querySelectorAll('.char:not(.sub)').length, tile: window.vizDebug().points.some((q) => q.full?.endsWith('/viz-note.txt')), evs: document.querySelectorAll('.lane .ev').length, res: document.querySelector('.lane .res')?.innerText }), id);
		check('live page: the character, its file tile and its lane', pg.chars >= 1 && pg.tile && pg.evs >= 3, JSON.stringify(pg));
		await page.locator('.char:not(.sub) .in').first().click({ force: true }); await sleep(300);
		await page.screenshot({ path: SHOTS + '/live.png' });
		await fetch(`${BASE}/api/sessions/${id}`, { method: 'PATCH', headers: J, body: JSON.stringify({ archived: true }) });
	}
	check('no page errors (live)', errors.length === 0, errors.join(' | ').slice(0, 300));
	await ctx.close();
}
await browser.close();
console.log(failed ? `\n${failed} FAILED` : '\nall ok'); process.exit(failed ? 1 : 0);
