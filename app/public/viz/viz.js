/* Agent visualizer prototype (Ben, 2026-11-18). Reads GET /api/viz (lib/viz.mjs) every 2 s and draws:
   - the touched part of the filesystem as a treemap: folders are nested plots, files are tiles tinted by who was last there
     (fading with time) and marked with the kind of the strongest call on them;
   - every agent as a character made from its chat's identicon (same hash and hue as the sidebar's mark), standing on the
     file it last touched; subagents are small ones in the same colour. Bubble = the running tool call or thinking dots,
     two bars = CPU (amber) and RAM (blue), size grows with RAM, glow with CPU;
   - tool calls by kind (shape + colour) as sparks flying to their file, and on one timeline lane per agent (last 10 min).
   Hover anything for a tooltip; click a character, lane or tile for the panel. ?demo=1 draws made-up agents (tests, previews). */
'use strict';
const $ = (id) => document.getElementById(id);
const DEMO = new URLSearchParams(location.search).has('demo');
/* Inside build (Ben, 2026-11-19: "integrate the agent visualizer into build"): ?embed=1 is the #/viz page (☰ and ✕ in the bar,
   links to chats and files open in build itself), ?bg=1 the background behind a chat (the map alone: no bar, lanes, key or
   panel; build lets no pointer through). Build sends {t:'viz', a:'pause'|'resume'}: paused, nothing runs at all (no frames,
   no polling, no version check), so a hidden frame costs nothing. */
const EMBED = new URLSearchParams(location.search).has('embed'), BG = new URLSearchParams(location.search).has('bg');
let PAUSED = false, RAF = 0;
const QKEY = BG ? 'viz-q2-bg' : 'viz-q2'; // the background's quality step-down is its own, not the page's
const off = () => document.hidden || PAUSED;
window.vizPaused = () => ({ paused: PAUSED, raf: RAF !== 0, timers: TIMERS.length, embed: EMBED, bg: BG }); // for tests (e2e-vizbg)
document.body.classList.toggle('embed', EMBED); document.body.classList.toggle('bg', BG);
const POLL_MS = 2000, WINDOW_MS = 10 * 60_000;
/* The density knob (Ben, 2026-11-18: "add a density knob on the page"): how much is drawn, 1 sparse ... 5 dense. Level 3 is
   what the page drew before there was a knob. files = file points in all, awake / idle = per chat, calls = call dots per tool,
   callMs = how long a call's own dot stays (fading), chats = how many idle chats (the most recent) get files and tools at all
   (the others are only their character and their lane), line = weight of the spokes, tree = weight of the folder tree,
   treeFiles = whether the tree is joined to each file or only folder to folder. The feed itself is not changed. */
const DENSITY = {
	1: { files: 40, awake: 10, idle: 4, calls: 6, callMs: 2 * 60_000, chats: 2, line: .6, tree: .5, treeFiles: false },
	2: { files: 90, awake: 24, idle: 8, calls: 12, callMs: 4 * 60_000, chats: 6, line: .8, tree: .75, treeFiles: true },
	3: { files: 150, awake: 40, idle: 14, calls: 24, callMs: 6 * 60_000, chats: Infinity, line: 1, tree: 1, treeFiles: true },
	4: { files: 220, awake: 60, idle: 22, calls: 36, callMs: 9 * 60_000, chats: Infinity, line: 1.15, tree: 1.3, treeFiles: true },
	5: { files: 300, awake: 80, idle: 30, calls: 48, callMs: 12 * 60_000, chats: Infinity, line: 1.3, tree: 1.6, treeFiles: true },
};
const dens = () => DENSITY[S.density] || DENSITY[3];
const KINDS = ['edit', 'write', 'read', 'search', 'command', 'web', 'agent', 'ask', 'plan', 'other'];
const KIND_WORD = { edit: 'edit', write: 'write', read: 'read', search: 'search', command: 'command', web: 'web', agent: 'subagent', ask: 'question', plan: 'plan', other: 'other tool' };
const RANK = { write: 6, edit: 5, command: 4, search: 3, read: 2 };
const SVGNS = 'http://www.w3.org/2000/svg';

function h(tag, attrs, ...kids) {
	const el = document.createElement(tag);
	for (const [k, v] of Object.entries(attrs || {})) { if (v == null || v === false) continue; if (k === 'class') el.className = v; else if (k === 'style') el.style.cssText = v; else if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else el.setAttribute(k, v === true ? '' : v); }
	for (const k of kids.flat()) if (k != null && k !== false) el.append(k.nodeType ? k : String(k));
	return el;
}
function svg(tag, attrs, ...kids) { const el = document.createElementNS(SVGNS, tag); for (const [k, v] of Object.entries(attrs || {})) if (v != null) el.setAttribute(k, v); for (const k of kids.flat()) if (k) el.append(k); return el; }

/* a kind of tool call is a colour, never an icon (Ben, 2026-11-18: "instead of icons ... something more abstract") */
function glyph(kind, size = 10) { return svg('svg', { viewBox: '0 0 10 10', width: size, height: size, class: 'gl k-' + kind }, svg('circle', { cx: 5, cy: 5, r: 3.4, fill: 'currentColor' })); }
const opKind = (op) => op === 'bash' ? 'command' : op;

/* the identicon: the same hash, generator and 12 hues as identUrl() in js/marks.js, as a 5x5 grid of cells */
const IDENT_HUES = [4, 28, 46, 78, 140, 168, 190, 212, 238, 268, 300, 334];
const identHash = (id) => { let x = 2166136261; for (let i = 0; i < id.length; i++) { x ^= id.charCodeAt(i); x = Math.imul(x, 16777619); } return x >>> 0; };
const hueOf = (id, m) => Number.isInteger(m?.hue) ? m.hue : IDENT_HUES[identHash(id) % IDENT_HUES.length];
function cellsOf(id, m) {
	let seed = identHash(m?.seed ? id + ':' + m.seed : id);
	const rnd = () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
	const g = Array.from({ length: 5 }, () => Array(5).fill(false)); let n = 0;
	for (let y = 0; y < 5; y++) for (let x = 0; x < 3; x++) if (rnd() > .45) { n++; g[y][x] = g[y][4 - x] = true; }
	if (n < 3) g[2][2] = g[1][1] = g[1][3] = true;
	return g;
}
const colorOf = (hue, l = 66) => `hsl(${hue} 72% ${l}%)`;
/* the character is generated, not fixed (Ben, 2026-11-18: "generative based on the current activity or random seeding from the
   live data, so there is a good amount of variance as well as indicates type of work being performed"):
   - core: the chat's identicon pattern in its hue (who it is);
   - anatomy from the id's hash (stable per chat): antennae/ears/horn, feet;
   - plumage: a ring of cells around the core grown from the LIVE calls: each call of the last 90 s lights one mirrored pair,
     its place hashed from the call's id, its colour the call's kind, fading with age. A chat that edits wears amber, one that
     reads wears blue, a busy one is bushy, a quiet one is bare;
   - gaze and gait follow the kind of work (`act`): eyes down a page while reading, darting while searching, up while thinking;
     the wrapper's `act-*` class picks the movement. */
const PLUME_MS = 90_000, SLOTS = [[0, 0], [1, 0], [2, 0], [3, 0], [0, 1], [0, 2], [0, 3], [0, 4], [0, 5], [0, 6]]; // left half of the ring, mirrored
const GAZE = { read: [0, .9], edit: [-.5, .8], write: [-.5, .8], search: [.9, 0], command: [0, .3], web: [.6, -.6], agent: [.8, .2], think: [.3, -.9], ask: [0, 0], idle: [0, 0], plan: [0, .6], other: [0, 0] };
const ACT_WORD = { read: 'reading', edit: 'editing', write: 'writing files', search: 'searching', command: 'running commands', web: 'on the web', agent: 'directing subagents', think: 'thinking', ask: 'waiting for you', idle: 'idle', plan: 'planning', other: 'using tools', asleep: 'asleep' };
// whose is it: a running subagent's, else the chat's own (a finished subagent's and a script's inner calls count as the chat's)
const whose = (a, by) => { const run = new Set(a.subagents.map((x) => x.id)); return by == null ? (c) => !c.by || !run.has(c.by) : (c) => c.by === by; };
function liveOf(a, by, now) {
	const mine = a.calls.filter(whose(a, by)), plume = [], n = {};
	for (const c of mine) { if (!c.at || now - c.at > PLUME_MS) continue; plume.push({ slot: identHash(c.id) % SLOTS.length, kind: c.kind, age: Math.min(3, Math.floor(4 * (now - c.at) / PLUME_MS)) }); if (now - c.at < 40_000) n[c.kind] = (n[c.kind] || 0) + 1; }
	const open = a.awake && mine.find((c) => c.open), top = Object.entries(n).sort((x, y) => y[1] - x[1])[0]?.[0];
	const act = !a.awake ? 'asleep' : by == null && a.state === 'requires_action' ? 'ask' : open ? open.kind : (by != null || a.working) ? (top || 'think') : 'idle';
	return { act, plume, sig: act + ';' + plume.map((p) => p.slot + p.kind[0] + p.age).join('') };
}
function body(id, mark, hue, px, live) {
	const g = cellsOf(id, mark), u = 4, W = 5 * u, fill = colorOf(hue), dark = `hsl(${hue} 45% 20%)`, A = identHash(id + '~anatomy');
	const top = (A >>> 2) % 4, feet = (A >>> 4) % 3, act = live?.act || 'idle';
	const s = svg('svg', { viewBox: `${-u - 1} ${-u - 1} ${W + 2 * u + 2} ${W + 2 * u + 4}`, width: px * (W + 2 * u + 2) / (W + 2), height: px * (W + 2 * u + 4) / (W + 2) });
	// plumage first, so the core and face sit on top
	const seen = new Set();
	for (const p of live?.plume || []) {
		if (seen.has(p.slot)) continue; seen.add(p.slot);
		const [x, y] = SLOTS[p.slot], op = [1, .8, .58, .36][p.age];
		for (const cx of x === 3 ? [3] : [x, 6 - x]) s.append(svg('rect', { x: (cx - 1) * u + .35, y: (y - 1) * u + .35, width: u - .7, height: u - .7, rx: 1.1, fill: 'currentColor', class: 'pl k-' + p.kind, opacity: op }));
	}
	if (top === 1) for (const x of [1, 3]) s.append(svg('rect', { x: x * u + 1.5, y: -3.2, width: 1, height: 3.4, fill }), svg('circle', { cx: x * u + 2, cy: -3.4, r: 1.1, fill }));
	else if (top === 2) for (const x of [0, 4]) s.append(svg('path', { d: `M${x * u + .3} .4h${u - .6}l${x ? -.2 : -(u - 1)} -3.4z`, fill }));
	else if (top === 3) s.append(svg('rect', { x: 2 * u + 1.5, y: -3.6, width: 1, height: 3.8, fill }), svg('rect', { x: 2 * u + .7, y: -4.6, width: 2.6, height: 1.6, rx: .5, fill }));
	s.append(svg('rect', { x: 0, y: 0, width: W, height: W, rx: 3, fill: dark, opacity: .9 })); // a backing, so a sparse pattern still reads as one creature
	for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) if (g[y][x]) s.append(svg('rect', { x: x * u + .2, y: y * u + .2, width: u - .4, height: u - .4, rx: .6, fill }));
	const ey = g[1][1] ? (g[2][1] ? 1 : 2) : 1, [gx, gy] = GAZE[act] || [0, 0], face = svg('g', { class: 'face' });
	// quiet eyes (Ben, 2026-11-18: "the eyes are too goofy"): two small dark marks set into the pattern, no whites; they still look where the work is
	const y0 = ey * u, ink = `hsl(${hue} 50% 11%)`;
	for (const x of [1, 3]) {
		if (!g[ey][x]) s.append(svg('rect', { x: x * u + .2, y: y0 + .2, width: u - .4, height: u - .4, rx: .6, fill }));
		face.append(svg('rect', { x: x * u + u / 2 - .8 + gx * .45, y: y0 + u / 2 - 1.05 + gy * .4, width: 1.6, height: 2.1, rx: .8, fill: ink, class: 'eye pupil' }));
	}
	s.append(face);
	const fx = feet === 0 ? [1, 3] : feet === 1 ? [0.5, 2, 3.5] : [0.2, 1.4, 2.6, 3.8];
	fx.forEach((x, i) => s.append(svg('rect', { x: x * u + .3, y: W + .4, width: (feet === 2 ? u - 1.4 : u - .6), height: 2.6, rx: .8, fill, class: 'foot ' + (i % 2 ? 'b' : 'a') })));
	return h('span', { class: 'body act-' + act }, s);
}

const ago = (t, now) => { if (!t) return 'earlier'; const s = Math.max(0, Math.round((now - t) / 1000)); return s < 5 ? 'now' : s < 60 ? s + 's ago' : s < 3600 ? Math.round(s / 60) + 'm ago' : Math.round(s / 3600) + 'h ago'; };
const fmtRam = (b) => b == null ? '–' : b >= 2 ** 30 ? (b / 2 ** 30).toFixed(1) + ' GB' : Math.round(b / 2 ** 20) + ' MB';
const fmtCpu = (c) => c == null ? '–' : (c >= 10 ? Math.round(c) : c.toFixed(1)) + '%';
const cpuFrac = (c) => c == null ? 0 : Math.min(1, Math.sqrt(c / 400));
const ramFrac = (b) => b == null ? 0 : Math.min(1, Math.sqrt(b / (4 * 2 ** 30)));
const fmtRate = (b) => b == null ? '–' : b >= 2 ** 20 ? (b / 2 ** 20).toFixed(1) + ' MB/s' : b >= 1024 ? Math.round(b / 1024) + ' kB/s' : Math.round(b) + ' B/s';
const clipT = (s, n) => s && s.length > n ? s.slice(0, n - 1) + '…' : s || '';

const S = { data: null, first: true, sel: null, seen: new Set(), nodes: new Map(), chars: new Map(), lanes: new Map(), pos: new Map(), hist: new Map(), rects: new Map(), err: 0 };

/* ----- the filesystem as a tree, then a treemap ----- */
// how present a chat is: full while awake, then fading with the time since it last did anything (Ben, 2026-11-18:
// "continuously fading out as time passes / they are idle"), never quite gone while the feed still lists it
const fadeOf = (a, now) => a.awake ? 1 : Math.max(.16, Math.exp(-Math.max(0, now - (a.lastAt || 0)) / (45 * 60_000)));
/* Places outside this machine (Ben, 2026-11-19: "represent elsewhere and web locations more consistently ... cluster similar
   locations together", "distinguish other location and web visually", "web should be mapped out on the graph"). The server names
   each place once (lib/vizplace.mjs, canonical `@` paths) and sends `places`: per place key its name, cluster and whether it is
   web. On the map the web is a region of its own laid out like folders, cluster → site → page (`web/Google/mail.google.com/…`),
   drawn as violet globes; other places (machines, local services) are the `elsewhere` region, cluster → machine → path, drawn as
   sand-coloured screens. The band at the top keeps only live connections, named and drawn the same way. */
const PLACES = new Map(), PLACE_COL = { web: '#c4a7f5', away: '#d9b38c' };
function placeOfPath(p) {
	const i = p.indexOf(':'), where = p.slice(1, i), rest = p.slice(i + 1).split('/').filter(Boolean);
	const host = where === 'web' ? rest.shift() || 'search' : null, key = where === 'web' ? 'web:' + host : 'at:' + where;
	const pl = PLACES.get(key) || (where === 'web' ? { name: host === 'search' ? 'Web search' : host, group: host === 'search' ? 'Search' : /^\d+(\.\d+){3}$/.test(host) ? 'Elsewhere' : host.split('.').slice(-2).join('.'), web: true } : { name: where, group: where, web: false });
	return { ...pl, key, where, rest };
}
const placeLabel = (p) => { const pl = placeOfPath(p); return pl.web ? [pl.name, ...pl.rest].join('/') : `${pl.name}:${pl.rest.join('/')}`; };
function segs(p, d) {
	// `@where:path` is not on this machine (lib/viz.mjs canonPlace): the web region, or the region of other places
	if (p[0] === '@') { const pl = placeOfPath(p); return [pl.web ? 'web' : 'elsewhere', pl.group, ...(pl.name !== pl.group ? [pl.name] : []), ...pl.rest]; }
	for (const [root, name] of [[d.workspace, 'workspace'], [d.home, '~']]) if (root && (p === root || p.startsWith(root + '/'))) return [name, ...p.slice(root.length).split('/').filter(Boolean)];
	return ['/', ...p.split('/').filter(Boolean)];
}
function buildTree(d) {
	const root = { name: '', key: '', kids: new Map(), touches: [], bases: [], depth: 0 };
	const add = (p) => {
		let n = root, key = '';
		for (const s of segs(p, d)) { key += '/' + s; let k = n.kids.get(s); if (!k) { k = { name: s, key, kids: new Map(), touches: [], bases: [], full: null }; n.kids.set(s, k); } n = k; }
		n.full = p; return n;
	};
	// newest files only, so a long session does not turn the map to dust
	const latest = new Map();
	for (const a of d.agents) for (const t of a.touches) { const x = latest.get(t.path); if (!x || (t.at || 0) > x) latest.set(t.path, Math.max(t.at || 1, x || 0)); }
	const keep = new Set([...latest].sort((x, y) => y[1] - x[1]).slice(0, dens().files).map((x) => x[0]));
	for (const a of d.agents) {
		if (a.cwd) add(a.cwd).bases.push(a);
		for (const t of a.touches) if (keep.has(t.path)) add(t.path).touches.push({ ...t, agent: a });
	}
	const squash = (n) => {
		for (const [k, kid] of [...n.kids]) {
			let c = kid;
			while (c.kids.size === 1 && !c.touches.length && !c.bases.length) { const only = [...c.kids.values()][0]; only.name = c.name.replace(/\/$/, '') + '/' + only.name; c = only; }
			if (c !== kid) { n.kids.delete(k); n.kids.set(c.name, c); }
			squash(c);
		}
	};
	squash(root);
	const weigh = (n, depth) => {
		n.depth = depth; n.dir = n.kids.size > 0 || (!n.touches.length && n.bases.length > 0) || n.touches.every((t) => t.op === 'search');
		if (!n.kids.size) return n.v = n.dir ? 2.4 : 1 + Math.log2(1 + n.touches.length);
		let v = .5; for (const k of n.kids.values()) v += weigh(k, depth + 1);
		return n.v = v;
	};
	weigh(root, 0);
	return root;
}
function squarify(nodes, x, y, w, h) {
	const total = nodes.reduce((s, n) => s + n.v, 0);
	if (!total || !(w > 0) || !(h > 0)) { for (const n of nodes) n.r = { x, y, w: Math.max(0, w || 0), h: Math.max(0, h || 0) }; return; } // no room: everything collapses onto the spot
	const k = w * h / total, items = nodes.map((n) => ({ n, a: n.v * k }));
	const worst = (row, side) => { let sum = 0, mx = 0, mn = Infinity; for (const r of row) { sum += r.a; mx = Math.max(mx, r.a); mn = Math.min(mn, r.a); } return Math.max(side * side * mx / (sum * sum), sum * sum / (side * side * mn)); };
	let r = { x, y, w, h }, row = [];
	const place = () => {
		const sum = row.reduce((s, i) => s + i.a, 0);
		if (r.w >= r.h) { const cw = sum / r.h; let yy = r.y; for (const i of row) { const hh = i.a / cw; i.n.r = { x: r.x, y: yy, w: cw, h: hh }; yy += hh; } r = { x: r.x + cw, y: r.y, w: r.w - cw, h: r.h }; }
		else { const rh = sum / r.w; let xx = r.x; for (const i of row) { const ww = i.a / rh; i.n.r = { x: xx, y: r.y, w: ww, h: rh }; xx += ww; } r = { x: r.x, y: r.y + rh, w: r.w, h: r.h - rh }; }
		row = [];
	};
	while (items.length) {
		const side = Math.min(r.w, r.h);
		if (!row.length || worst([...row, items[0]], side) <= worst(row, side)) row.push(items.shift()); else place();
	}
	if (row.length) place();
}
function layout(n) {
	const kids = [...n.kids.values()].sort((a, b) => (b.dir - a.dir) || (a.name < b.name ? -1 : 1)); // by name: tiles keep their places as files arrive
	if (!kids.length) return;
	const r = n.r, head = n.depth && r.w > 46 && r.h > 30 && document.body.classList.contains('labels') ? 14 : n.depth ? 3 : 0, pad = n.depth ? 3 : 0;
	n.head = head >= 14;
	squarify(kids, r.x + pad, r.y + head, r.w - 2 * pad, r.h - head - pad);
	for (const k of kids) { const g = k.dir ? 2 : 1.5; const r0 = k.r || { x: r.x, y: r.y, w: 0, h: 0 }; k.r = { x: r0.x + g, y: r0.y + g, w: Math.max(0, r0.w - 2 * g), h: Math.max(0, r0.h - 2 * g) }; layout(k); }
}

/* ----- drawing ----- */
function tileState(n, now) {
	let last = null, best = null, open = null;
	for (const t of n.touches) {
		if (!last || (t.at || 0) > (last.at || 0)) last = t;
		const k = opKind(t.op); if (!best || (RANK[k] || 1) > (RANK[best] || 1)) best = k;
		if (t.open && t.agent.awake) open = t;
	}
	const age = last?.at ? now - last.at : Infinity;
	return { last, kind: open ? opKind(open.op) : best || 'read', open, heat: last ? (last.at ? .04 + .3 * Math.exp(-age / 240_000) + .13 * Math.exp(-age / 5_400_000) : .04) : 0, hue: last ? hueOf(last.agent.id, last.agent.mark) : null };
}
/* ----- the filesystem as a mesh (Ben, 2026-11-18: "more of a mesh rather than tiled", he picked the triangulated net; "cpu and
   ram should be more visually represented with their activity/size/particle effects"; "instead of icons to differentiate tool
   use ... something more abstract"). One canvas, one animation loop:
   - vertices: every touched file (and searched folder) sits where its treemap tile would be, so files of one folder cluster
     and keep their places; a jittered background lattice fills the rest. All of it is Delaunay-triangulated into one net.
     Edges inside a top-level folder are brighter than the seams between folders.
   - heat: a file vertex glows in the hue of the chat that was last there (fading over minutes) and lights the triangles around it.
   - RAM is mass: a halo and orbiting motes sized by it, and the net bulges away from the agent as if it had weight.
   - CPU is energy: sparks thrown off at a rate and speed that follow it, green ones for the share its tools burn; the net
     trembles near a busy agent. Disk I/O falls as pale squares, network traffic streaks to (tx) and from (rx) the top edge.
   - a tool call is a pulse in its kind's colour running along the net's edges from the agent to its file, ending in a motion
     of its own: read draws a ring inwards, edit and write flare outwards, search sweeps a wide ring, a command bursts at the
     agent, web leaves through the top. No icons anywhere: kinds are colours (and bar heights on the lanes). */
const KCOL = { read: '#8fb8f2', edit: '#f2c94c', write: '#f0956a', search: '#7fd0cf', command: '#a9cf8e', web: '#c4a7f5', agent: '#f59ac4', ask: '#f06a6a', plan: '#b8b2a7', other: '#8a857c' };
const M = { files: new Map(), lattice: [], latSig: '', all: [], tris: [], edges: [], adj: [], sig: '', dirs: [], pulses: [], rings: [], parts: [], agents: new Map(), hover: null, last: 0, launched: 0, w: 0, h: 0 };
const cv = $('mesh'), cx = cv.getContext('2d'), cv0 = document.createElement('canvas'), cx0 = cv0.getContext('2d'), REDUCED = { matches: false };
/* Motion is this page's content, so it moves whatever the system's Reduce Motion says (Ben, 2026-11-18: on his MacBook Air,
   which has Reduce Motion on, nothing drifted or orbited and the map only changed with each poll: "orbits and position
   updates don't happen more than once a second"). The motion button (M) stills it by hand; kept per browser. */
function setMotion(on) { REDUCED.matches = !on; document.body.classList.toggle('still', !on); const b = $('motion'); if (b) b.setAttribute('aria-pressed', on); try { localStorage.setItem('viz-motion', on ? '1' : '0'); } catch {} }
{ let on = true; try { on = localStorage.getItem('viz-motion') !== '0'; } catch {} setMotion(on); $('motion')?.addEventListener('click', () => setMotion(REDUCED.matches)); document.addEventListener('keydown', (e) => { if ((e.key === 'm' || e.key === 'M') && !e.ctrlKey && !e.metaKey && !e.altKey && !/^(INPUT|TEXTAREA)$/.test(e.target.tagName || '')) setMotion(REDUCED.matches); }); }
const frac = (s) => (identHash(s) % 10007) / 10007;
function delaunay(P) { // Bowyer-Watson over the points' target places
	const n = P.length; if (n < 3) return [];
	let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
	for (const p of P) { x0 = Math.min(x0, p.tx); y0 = Math.min(y0, p.ty); x1 = Math.max(x1, p.tx); y1 = Math.max(y1, p.ty); }
	const dm = Math.max(x1 - x0, y1 - y0, 1) * 20, mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
	const X = P.map((p) => p.tx), Y = P.map((p) => p.ty); X.push(mx - dm, mx, mx + dm); Y.push(my - dm, my + dm, my - dm);
	const mk = (a, b, c) => {
		const ax = X[a], ay = Y[a], bx = X[b], by = Y[b], cx_ = X[c], cy_ = Y[c], d = 2 * (ax * (by - cy_) + bx * (cy_ - ay) + cx_ * (ay - by));
		if (Math.abs(d) < 1e-9) return { a, b, c, x: 0, y: 0, r2: Infinity };
		const ux = ((ax * ax + ay * ay) * (by - cy_) + (bx * bx + by * by) * (cy_ - ay) + (cx_ * cx_ + cy_ * cy_) * (ay - by)) / d, uy = ((ax * ax + ay * ay) * (cx_ - bx) + (bx * bx + by * by) * (ax - cx_) + (cx_ * cx_ + cy_ * cy_) * (bx - ax)) / d;
		return { a, b, c, x: ux, y: uy, r2: (ax - ux) ** 2 + (ay - uy) ** 2 };
	};
	let tris = [mk(n, n + 1, n + 2)];
	for (let i = 0; i < n; i++) {
		const edges = new Map(), keep = [];
		for (const t of tris) {
			if ((X[i] - t.x) ** 2 + (Y[i] - t.y) ** 2 < t.r2) for (const [u, v] of [[t.a, t.b], [t.b, t.c], [t.c, t.a]]) { const k = u < v ? u * 100003 + v : v * 100003 + u; edges.set(k, edges.has(k) ? null : [u, v]); }
			else keep.push(t);
		}
		for (const e of edges.values()) if (e) keep.push(mk(e[0], e[1], i));
		tris = keep;
	}
	return tris.filter((t) => t.a < n && t.b < n && t.c < n).map((t) => [t.a, t.b, t.c]);
}
/* Constellations (Ben, 2026-11-18, picked from the six sketches in workspace/pages/build-viz-concepts: "I like the
   constellations the best"; this replaces the triangulated net and the drifting points). A position now answers "which agent
   is on it, and how recently":
   - every chat is a centre. The awake and most recent ones are in the middle, older ones further out along a spiral, and an
     idle chat's whole constellation shrinks as it fades;
   - a file orbits the chat that touched it: close in when it was just touched, drifting outwards as that gets longer ago.
     Files of one folder share a sector (the angle is hashed from the folder), so the folder still shows as a direction;
   - a file two chats both touched sits between them, pulled by whoever was there more recently, and wears a white ring:
     that is where their work overlaps. */
/* A file's dot says three things (Ben, 2026-11-18: "the halo dots are not distinct enough. should indicate file type or action"):
   its SHAPE is what kind of file it is, its FILL the last thing done to it (the call kinds' colours), its thin OUTLINE the
   chat that did it. Places elsewhere are drawn hollow. */
const TYPES = [['code', /\.(m?[jt]sx?|py|css|html?|sh|zsh|swift|c|h|cc|cpp|go|rs|rb|java|kt|lua|sql|vue|svelte)$/i], ['doc', /\.(md|txt|pdf|docx?|rst|tex|log|out)$/i], ['data', /\.(json|jsonl|ya?ml|toml|csv|tsv|xml|ini|env|lock|conf|plist|service|timer|xlsx?)$/i], ['media', /\.(png|jpe?g|gif|webp|svg|mp3|wav|m4a|mp4|mov|webm|ico|woff2?)$/i]];
const TYPE_WORD = { code: 'code', doc: 'document', data: 'data or config', media: 'media', folder: 'folder', web: 'web place', away: 'another machine or service', other: 'other file' };
function typeOf(path, touches) {
	if (path[0] === '@') return placeOfPath(path).web ? 'web' : 'away';
	for (const [t, re] of TYPES) if (re.test(path)) return t;
	return touches.every((x) => x.op === 'search' || x.op === 'bash') || !/\.[A-Za-z0-9]{1,8}$/.test(path) ? 'folder' : 'other';
}
function shape(c, type, x, y, r) { // circle = code, square = document, diamond = data, triangle = media, ring = folder, small circle = other
	c.beginPath();
	if (type === 'doc') c.rect(x - r * .88, y - r * .88, r * 1.76, r * 1.76);
	else if (type === 'data') { c.moveTo(x, y - r * 1.25); c.lineTo(x + r * 1.25, y); c.lineTo(x, y + r * 1.25); c.lineTo(x - r * 1.25, y); c.closePath(); }
	else if (type === 'web') { c.arc(x, y, r * 1.1, 0, 6.283); c.moveTo(x - r * 1.1, y); c.lineTo(x + r * 1.1, y); c.moveTo(x + r * .45, y); c.ellipse(x, y, r * .45, r * 1.1, 0, 0, 6.283); } // a globe
	else if (type === 'away') { c.rect(x - r * 1.15, y - r * .9, r * 2.3, r * 1.5); c.moveTo(x - r * .55, y + r * 1.2); c.lineTo(x + r * .55, y + r * 1.2); } // a screen on its stand
	else if (type === 'media') { c.moveTo(x, y - r * 1.25); c.lineTo(x + r * 1.2, y + r * .9); c.lineTo(x - r * 1.2, y + r * .9); c.closePath(); }
	else c.arc(x, y, type === 'other' ? r * .8 : r, 0, 6.283);
}
// a shell command is filed under what it runs (git, node, python, search ...: lib/viz.mjs cmdType), every other call under its tool
const toolKey = (c) => c.tool === 'Bash' ? (c.host ? 'Remote:' + c.host : 'Bash:' + (c.cmd || 'shell')) : c.tool; /* a command run on another machine (ssh, scp, rsync, vstun) is filed under that machine */
/* What a file's dot carries besides its shape (Ben, 2026-11-18, asked what else could show status and picked the per-file
   marks): its FILL is the mix of what was done to it (changes amber, looks blue, commands green, as slices; one kind = one
   colour); a red dot on its shoulder = a call on it failed; a small square at its foot = git's view (amber changed, hollow
   untracked, green added, red deleted); a coral glow and ring = two chats both changed it in the last 15 minutes. */
function mixOf(touches) {
	let chg = 0, look = 0, cmd = 0;
	for (const t of touches) { const k = opKind(t.op); if (k === 'edit' || k === 'write') chg++; else if (k === 'read' || k === 'search') look++; else cmd++; }
	return [[chg, KCOL.edit], [look, KCOL.read], [cmd, KCOL.command]].filter((x) => x[0]);
}
const GIT_COL = { M: '#f2c94c', A: '#4cb782', D: '#f06a6a', '?': '#ebe8e3' }, GIT_WORD = { M: 'changed', A: 'added', D: 'deleted', '?': 'not tracked' };
const fmtDur = (ms) => ms == null ? '' : ms < 1000 ? ms + ' ms' : ms < 60_000 ? (ms / 1000).toFixed(ms < 10_000 ? 1 : 0) + ' s' : Math.floor(ms / 60_000) + 'm ' + Math.round(ms % 60_000 / 1000) + 's';
const providerOf = (tool) => tool.startsWith('mcp__') ? tool.split('__')[1].replace(/^claude_ai_/, '').replace(/_/g, ' ') : 'Claude Code';
const HIST = { id: '@hist', title: 'earlier chats', awake: false, mark: null, calls: [], touches: [], subagents: [] };
function meshUpdate(d) {
	const w = $('stage').clientWidth, hh = $('stage').clientHeight, now = d.now, n = d.agents.length, seen = new Set();
	M.w = w; M.h = hh; S.rects.clear(); M.slots = new Map();
	// who touched what, and when last; at a low density only the most recent idle chats keep their files and tools
	const dn = dens(), bare = new Set(d.agents.filter((a) => !a.awake).sort((x, y) => (y.lastAt || 0) - (x.lastAt || 0)).slice(dn.chats)), by = new Map();
	for (const a of d.agents) {
		if (bare.has(a)) continue;
		const mine = new Map();
		for (const t of a.touches) { if (t.path[0] === '@' && String(t.tool || '').startsWith('mcp__') && !placeOfPath(t.path).web) continue; /* a local MCP server is a tool by the chat, not a place; a connector to a site is on the map */ const m = mine.get(t.path); if (!m) mine.set(t.path, { a, at: t.at || 0, open: t.open && a.awake, kind: opKind(t.op), call: t.tool === 'Bash' ? t.call : null, proc: t.proc || null, n: 1, ts: [t] }); else { m.n++; m.ts.push(t); if ((t.at || 0) > m.at) { m.at = t.at; m.kind = opKind(t.op); m.call = t.tool === 'Bash' ? t.call : null; m.proc = t.proc || null; } m.open ||= t.open && a.awake; } const mm = mine.get(t.path); if (t.lines > (mm.lines || 0)) mm.lines = t.lines; if ((t.op === 'edit' || t.op === 'write') && (t.at || 0) > (mm.wrote || 0)) mm.wrote = t.at || 1; }
		[...mine].sort((x, y) => y[1].at - x[1].at).slice(0, a.awake ? dn.awake : dn.idle).forEach(([path, m]) => { let l = by.get(path); if (!l) by.set(path, l = []); l.push(m); });
	}
	if (S.histIdx === 0) for (const [path, l] of by) { const keep = l.filter((m) => m.open || (m.at && now - m.at < 3600_000)); if (keep.length) by.set(path, keep); else by.delete(path); } // the last hour only
	let shown = [...by].sort((x, y) => Math.max(...y[1].map((o) => o.at)) - Math.max(...x[1].map((o) => o.at))).slice(0, dn.files);
	/* History (Ben, 2026-11-19: "the graph should be representative of all historical work. maybe this can be controlled with a
	   slider"; he chose files first and a window ending now): with the slider past six hours the server's digests of EVERY
	   transcript (/api/viz/history) add the files touched in that window, most work first, up to one and a half times the
	   live ones again. They belong to no character: `HIST` stands in as their owner, placed by folder direction and by age
	   (recent near the middle, old at the rim), drawn fainter the older they are, with no lines. Hover or click lists the
	   chats that touched them. A file that is on the map live as well keeps its live look and gains the history line. */
	M.histBy = new Map();
	if (S.histIdx >= 2 && S.past?.files) {
		const have = new Set(shown.map((x) => x[0])), room = Math.round(dn.files * 1.5), add = [];
		for (const hf of S.past.files) { M.histBy.set(hf.path, hf); if (have.has(hf.path) || add.length >= room) continue; const kind = hf.e ? 'edit' : hf.r ? 'read' : hf.c ? 'command' : 'search'; add.push([hf.path, [{ a: HIST, at: hf.last, open: false, kind, call: null, proc: null, n: hf.n, hist: hf, ts: [{ path: hf.path, op: kind, at: hf.last, tool: 'history', agent: HIST }] }]]); }
		shown = shown.concat(add);
	}
	/* every site the chats ever called (the server's ledger, d.sites, all time) is on the map as a web place too, faint like history,
	   within the history slider's window: a place reached only by git, npm or a connector is mapped like a fetched page */
	{
		const have = new Set(shown.map((x) => x[0])), win = HIST_STEPS[S.histIdx]?.[1], since = win === 0 ? 0 : now - (win ?? 6 * 3600_000), add = [];
		for (const st of d.sites || []) {
			if (!st.path || have.has(st.path) || (since && st.last < since)) continue; have.add(st.path);
			const hf = { path: st.path, n: st.n, r: st.n, e: 0, c: 0, s: 0, lines: 0, first: st.first, last: st.last, nchats: st.chats?.length || 0, chats: (st.chats || []).map((c) => ({ id: c.id, title: c.title, n: c.n, last: c.at })) };
			if (!M.histBy.has(st.path)) M.histBy.set(st.path, hf);
			add.push([st.path, [{ a: HIST, site: true, at: st.last, open: false, kind: 'web', call: null, proc: null, n: st.n, hist: hf, ts: [{ path: st.path, op: 'read', at: st.last, tool: 'history', agent: HIST }] }]]);
		}
		shown = shown.concat(add.slice(0, 40));
	}
	M.histN = shown.filter((x) => x[1][0].hist && !x[1][0].site).length; // older files from the slider (not the ledger's sites)
	/* The compass (Ben, 2026-11-18: "how about file system proximity?"): a direction on the page is a place in the folder tree,
	   the same for every chat. Folders take their angles in tree order, each as wide as it has files, so sibling folders are
	   neighbouring sectors and a project is one arc; a small gap separates projects. */
	const dirs = new Map();
	for (const [path] of shown) { const sg = segs(path, d), key = sg.slice(0, -1).join('/') || sg[0]; let e = dirs.get(key); if (!e) dirs.set(key, e = { sg: sg.slice(0, -1), files: [] }); e.files.push(path); }
	const order = [...dirs.values()].sort((x, y) => { for (let k = 0; k < Math.max(x.sg.length, y.sg.length); k++) { if (x.sg[k] === y.sg[k]) continue; if (x.sg[k] == null) return -1; if (y.sg[k] == null) return 1; return x.sg[k] < y.sg[k] ? -1 : 1; } return 0; });
	const group = (e) => (e.sg[0] === 'workspace' || e.sg[0] === 'elsewhere' || e.sg[0] === 'web' ? e.sg.slice(0, 2).join('/') : e.sg[0]) || '/';
	let units = 0, prevG = null; for (const e of order) { if (prevG != null && group(e) !== prevG) units += 1.6; units += e.files.length + .5; prevG = group(e); }
	units += 1.6;
	const angle = new Map(); M.compass = []; let at = 0; prevG = null;
	for (const e of order) {
		const g = group(e); if (g !== prevG) { if (prevG != null) at += 1.6; M.compass.push({ name: g.replace(/^(workspace|elsewhere|web)\//, ''), far: e.sg[0] === 'elsewhere' || e.sg[0] === 'web', web: e.sg[0] === 'web', a0: at / units * 6.283 - 1.5708, a1: 0 }); prevG = g; }
		e.files.sort().forEach((path, k) => angle.set(path, (at + .25 + k + .5) / units * 6.283 - 1.5708));
		at += e.files.length + .5; M.compass.at(-1).a1 = at / units * 6.283 - 1.5708;
	}
	// a chat sits in the direction of the folders it works in (recent work counts most), as far from the middle as it is down
	// the list (awake and most recent first); chats that would overlap step apart
	const base = Math.min(w, hh) * Math.max(.17, Math.min(.4, .78 / Math.sqrt(Math.max(1, n))));
	d.agents.forEach((a, i) => {
		let sx = 0, sy = 0;
		for (const [path, owners] of shown) { const o = owners.find((q) => q.a === a); if (!o) continue; const wgt = .05 + Math.exp(-Math.max(0, now - (o.at || 0)) / 900_000), an = angle.get(path); sx += Math.cos(an) * wgt; sy += Math.sin(an) * wgt; }
		const an = sx || sy ? Math.atan2(sy, sx) : i * 2.39996 + .7, fade = fadeOf(a, now),
			// how far from the middle is TIME (Ben, 2026-11-18: "should be time based"): the time since it last did anything. Working
			// now = at the centre; ten minutes idle about a fifth of the way out, an hour about two thirds, three hours at the rim.
			idle = a.working ? 0 : Math.max(0, now - (a.lastAt || 0)), rr = n === 1 ? 0 : Math.min(1, (a.awake ? .04 : .1) + .9 * (1 - Math.exp(-idle / 3_300_000)));
		M.slots.set(a.id, { x: w / 2 + Math.cos(an) * rr * (w / 2 - base * .55), y: hh / 2 + Math.sin(an) * rr * (hh / 2 - base * .5), R: base * (.42 + .58 * fade), fade, hue: hueOf(a.id, a.mark), a });
	});
	/* The tool ring (Ben, 2026-11-18: "the different types of tool calls should be distinct and clustered based on tool
	   provider"): every tool a chat has used lately is its own dot on a tight ring around it, coloured by its kind, sized by
	   how often, grouped into one arc per provider: Claude Code's own tools first, then each MCP server. */
	for (const sl of M.slots.values()) {
		if (bare.has(sl.a)) { sl.tools = []; sl.arcs = []; continue; }
		const tools = new Map();
		for (const c of sl.a.calls) { if (c.by) continue; const tk = toolKey(c); let tl = tools.get(tk); if (!tl) tools.set(tk, tl = { key: 'tool:' + sl.a.id + ':' + tk, tool: tk, provider: c.tool === 'Bash' ? (c.host ? 'Remote machines' : 'Shell') : providerOf(c.tool), name: c.tool === 'Bash' ? c.host || c.cmd || 'shell' : c.tool.startsWith('mcp__') ? c.tool.split('__').slice(2).join('_') || c.tool : c.tool, kind: c.kind, n: 0, last: 0, open: false, own: sl, calls: [] }); tl.n++; if ((c.at || 0) > tl.last) tl.last = c.at; tl.open ||= c.open && sl.a.awake; if (c.at && now - c.at < dn.callMs && tl.calls.length < dn.calls) tl.calls.push(c); }
		const groups = new Map(); for (const tl of tools.values()) { let g = groups.get(tl.provider); if (!g) groups.set(tl.provider, g = []); g.push(tl); }
		const rank = (p) => p === 'Claude Code' ? 0 : p === 'Shell' ? 1 : p === 'Remote machines' ? 2 : 3, order = [...groups].sort((x, y) => rank(x[0]) - rank(y[0]) || (x[0] < y[0] ? -1 : 1));
		const gap = order.length > 1 ? .9 : 0, units = Math.max(6.283 / .34, [...tools.values()].length + gap * order.length); let at = 0; /* a tool takes at most 0.34 rad, so a few tools are a short cluster, never a circle */ sl.arcs = []; const old = M.tools?.get(sl.a.id); sl.tools = []; /* only this render reads the last tools (their places): kept on the slot, each render's list held the one before it, and every feed with it (memory audit 2026-12-11: ~19 MB a minute) */
		for (const [prov, list] of order) {
			const a0 = at / Math.max(1, units) * 6.283 - 1.5708; list.sort((x, y) => KINDS.indexOf(x.kind) - KINDS.indexOf(y.kind) || (x.name < y.name ? -1 : 1));
			for (const tl of list) { tl.an = (at + .5) / Math.max(1, units) * 6.283 - 1.5708; at++; const was = old?.find((q) => q.tool === tl.tool); if (was) { tl.dx = was.dx; tl.dy = was.dy; } sl.tools.push(tl); }
			sl.arcs.push({ provider: prov, a0, a1: at / Math.max(1, units) * 6.283 - 1.5708, hue: prov === 'Claude Code' ? null : prov === 'Shell' ? 96 : prov === 'Remote machines' ? 268 : identHash(prov) % 360 }); at += gap;
		}
	}
	M.tools = new Map([...M.slots].map(([id, sl]) => [id, sl.tools]));
	const SL = [...M.slots.values()];
	for (let it = 0; it < 40; it++) for (let i = 0; i < SL.length; i++) for (let j = i + 1; j < SL.length; j++) {
		const A = SL[i], B = SL[j], need = (A.R + B.R) * .5 + 14, dx = B.x - A.x, dy = B.y - A.y, dd = Math.hypot(dx, dy) || .01; if (dd >= need) continue;
		const ux = dd > .1 ? dx / dd : Math.cos(i * 2.4), uy = dd > .1 ? dy / dd : Math.sin(i * 2.4), mv = (need - dd) / 2 * .6, wa = i < j ? .35 : .65; // the more recent one gives way less
		A.x = Math.max(30, Math.min(w - 30, A.x - ux * mv * wa * 2)); A.y = Math.max(34, Math.min(hh - 30, A.y - uy * mv * wa * 2)); B.x = Math.max(30, Math.min(w - 30, B.x + ux * mv * (1 - wa) * 2)); B.y = Math.max(34, Math.min(hh - 30, B.y + uy * mv * (1 - wa) * 2));
	}
	const TAU = 12 * 60_000, HSL = { x: w / 2, y: hh / 2, R: Math.min(w, hh) * .47, fade: .3, hue: 0 };
	for (const [path, owners] of shown) {
		const key = 'f:' + path, i = path.lastIndexOf('/'), dir = path[0] === '@' ? path.slice(0, path.indexOf(':')) : path.slice(0, i), name = path[0] === '@' ? placeLabel(path) : path.slice(i + 1) || path;
		let sx = 0, sy = 0, sw = 0; const own = [];
		for (const o of owners) {
			const hs = o.a === HIST, sl = hs ? HSL : M.slots.get(o.a.id), age = o.at ? Math.max(0, now - o.at) : 6 * TAU, wgt = hs ? 1 : Math.max(.02, Math.exp(-age / (15 * 60_000))) * (.3 + .7 * sl.fade);
			const an = angle.get(path), r0 = 56 + 46 * sl.fade, rad = hs ? sl.R * (.3 + .7 * Math.min(1, Math.log10(1 + age / 3600_000) / 3)) * (.86 + .14 * frac(path + 'r')) : r0 + (1 - Math.exp(-age / TAU)) * Math.max(10, sl.R - r0) * (.8 + .2 * frac(path + 'r'));
			sx += (sl.x + Math.cos(an) * rad) * wgt; sy += (sl.y + Math.sin(an) * rad * .92) * wgt; sw += wgt;
			own.push({ id: o.a.id, w: wgt, hue: sl.hue, open: o.open, kind: o.kind, call: o.call, proc: o.proc, lines: o.ts ? o.ts.reduce((q, t0) => q + (t0.lines || 0), 0) : o.lines || 0, n: o.n || 1, fade: sl.fade });
		}
		seen.add(key);
		// and a pull towards the folder's own place on the page (its compass direction, two thirds of the way out), so the
		// same folder gathers in one area whichever chats are in it (Ben: "let's add more filesystem proximity")
		const fa = angle.get(path), FS = owners[0].hist ? .25 : .5, hx = w / 2 + Math.cos(fa) * (w / 2 - 30) * .66, hy = hh / 2 + Math.sin(fa) * (hh / 2 - 30) * .66;
		const ax = Math.max(8, Math.min(w - 8, sx / sw * (1 - FS) + hx * FS)), ay = Math.max(8, Math.min(hh - 8, sy / sw * (1 - FS) + hy * FS));
		let p = M.files.get(key); if (!p) { const o0 = M.slots.get(owners[0].a.id) || HSL; p = { key, x: o0.x, y: o0.y, tx: ax, ty: ay, flash: 0, ph: frac(key) * 6.283 }; M.files.set(key, p); }
		const touches = owners.flatMap((o) => o.ts.map((t) => ({ ...t, agent: o.a }))), node = { name, full: path, key: path, touches, bases: [] };
		Object.assign(p, { ax, ay, n: node, full: path, far: path[0] === '@', dir: false, own, shared: own.filter((o) => o.w > .08).length > 1, type: typeOf(path, touches), mix: mixOf(touches), fails: touches.filter((t) => t.err).length, git: touches.find((t) => t.git)?.git || null, rivals: owners.filter((o) => o.wrote && now - o.wrote < 15 * 60_000).map((o) => o.a.title), st: tileState(node, now), size: Math.min(5, 2 + .8 * Math.log2(1 + touches.length)) });
		{ const hf = owners[0].hist; p.hist = hf || null; p.histAll = M.histBy.get(path) || null; if (hf) { const age = Math.max(0, now - hf.last); p.st.hue = null; p.histA = Math.max(.2, Math.min(1, 1.1 / (1 + Math.pow(age / 7_200_000, .5)))); p.size = Math.min(4.6, 1.5 + .55 * Math.log2(1 + hf.r + 3 * hf.e + .25 * hf.c)); } else p.histA = 1; }
		S.rects.set(path, { x: p.tx, y: p.ty, w: 0, h: 0, dir: false, p });
	}
	/* One node per folder (Ben, 2026-11-18: "files in common directory should revolve around a single node", then "no slow
	   rotation revolution. i mean just be distributed on the graph"): the folder's node sits where its files would have
	   gathered (the middle of their own places), and the files are spread evenly around it and stay put: one alone sits
	   just beside it, up to eight on a ring, more as a sunflower. The spacing follows the size slider. */
	{
		const fs = S.sats / 1.8;
		for (const e of dirs.values()) {
			const fps = e.files.map((path) => M.files.get('f:' + path)).filter(Boolean), m = fps.length; if (!m) continue;
			const spread = m === 1 ? 13 * fs : m <= 8 ? Math.max(15, m * 17 / 6.283) * fs : 10.5 * fs * Math.sqrt(m + .6);
			const hx = Math.max(8 + spread, Math.min(w - 8 - spread, fps.reduce((q, p) => q + p.ax, 0) / m)), hy = Math.max(8 + spread, Math.min(hh - 8 - spread, fps.reduce((q, p) => q + p.ay, 0) / m)), base = angle.get(e.files[0]) ?? 0;
			e.hub = { x: hx, y: hy, spread };
			fps.forEach((p, i) => { const r = m <= 8 ? spread : 10.5 * fs * Math.sqrt(i + 1.6), an = m <= 8 ? base + i * 6.283 / m : base + i * 2.39996; p.ax = Math.max(8, Math.min(w - 8, hx + Math.cos(an) * r)); p.ay = Math.max(8, Math.min(hh - 8, hy + Math.sin(an) * r)); });
		}
	}
	const goneNow = new Set(d.removed || []);
	for (const [key, p] of M.files) if (!seen.has(key)) { if (goneNow.has(p.full) && p.dx != null && !REDUCED.matches) { ring(p.dx, p.dy, 14, 2, KCOL.ask, 700, 1.6); ring(p.dx, p.dy, 5, 0.5, KCOL.ask, 500, 1.2, 150); } M.files.delete(key); } // a deleted file closes in a red ring and is gone
	/* The directory tree, drawn (Ben, 2026-11-18: "can we represent the directory tree and draw the file graph? for related
	   files?"): a node per folder that holds shown files, joined to each of them, and to its parent folder's node, up to the
	   project. A folder on the way that neither holds a file nor branches is skipped. Nodes have no place of their own:
	   each sits in the middle of what hangs under it, so the tree follows the files wherever their chats take them. */
	{
		const nodes = new Map(), get = (sg) => { const key = sg.join('/'); let nd = nodes.get(key); if (!nd) nodes.set(key, nd = { key, name: sg.at(-1) || '/', sg, files: [], kids: [], parent: null }); return nd; };
		for (const e of dirs.values()) { const nd = get(e.sg.length ? e.sg : ['/']); if (e.hub) nd.hub = nd.hub ? { x: (nd.hub.x + e.hub.x) / 2, y: (nd.hub.y + e.hub.y) / 2, spread: Math.max(nd.hub.spread, e.hub.spread) } : e.hub; for (const path of e.files) { const fp = M.files.get('f:' + path); if (fp) { nd.files.push(fp); fp.node = nd; } } for (let k = e.sg.length - 1; k >= 1; k--) get(e.sg.slice(0, k)); }
		for (const nd of nodes.values()) if (nd.sg.length > 1) { const par = nodes.get(nd.sg.slice(0, -1).join('/')); if (par) { nd.parent = par; par.kids.push(nd); } }
		for (const nd of [...nodes.values()].sort((x, y) => y.sg.length - x.sg.length)) if (!nd.files.length && nd.kids.length === 1 && nd.parent) { const only = nd.kids[0]; only.parent = nd.parent; nd.parent.kids[nd.parent.kids.indexOf(nd)] = only; nodes.delete(nd.key); } // a pass-through folder
		for (const nd of [...nodes.values()]) if (!nd.files.length && !nd.kids.length) nodes.delete(nd.key);
		const old = new Map((M.tree || []).map((q) => [q.key, q]));
		M.tree = [...nodes.values()].filter((nd) => nd.files.length || nd.kids.length > 1 || nd.parent).sort((x, y) => y.sg.length - x.sg.length); // deepest first: a parent is placed after its children
		for (const nd of M.tree) { const was = old.get(nd.key); if (was) { nd.x = was.x; nd.y = was.y; } }
	}
	/* The internet (Ben, 2026-11-18: "can we work on a better internet visualization?", he chose destinations): every far end
	   the awake chats' processes are connected to is a node in a band along the top, one node per NAME (so a provider's many
	   addresses are one), machines on the local network to the left as small squares. A flow joins each chat (or the
	   child process that holds the connection) to its ends: faint while idle, and carrying beads when bytes move, violet
	   going out, pale blue coming in, more of them the more bytes a second. */
	{
		const ends = new Map();
		for (const a of d.agents) for (const c of a.conns || []) {
			const key = c.pk || (c.kind === 'ip' ? c.ip : c.name), pl = PLACES.get(key); let e = ends.get(key);
			if (!e) ends.set(key, e = { key, name: pl?.name || c.name, group: pl?.group || '', web: pl ? pl.web : !c.lan, kind: c.kind, lan: pl ? !pl.web : Boolean(c.lan), ips: new Set(), ports: new Set(), rx: 0, tx: 0, n: 0, users: [] });
			e.ips.add(c.ip); e.ports.add(c.port); e.rx += c.rx; e.tx += c.tx; e.n += c.n;
			let u = e.users.find((q) => q.a === a); if (!u) e.users.push(u = { a, rx: 0, tx: 0, n: 0, pids: [] }); u.rx += c.rx; u.tx += c.tx; u.n += c.n; for (const pid of c.pids || []) if (!u.pids.includes(pid)) u.pids.push(pid);
		}
		/* Calls on the band (Ben, 2026-11-19: "show more network I/O ... internet calls and network activity from processes and
		   tool calls. Also show relevant links"): every tool call or command that reaches out (c.net from the feed: a fetched
		   page, a search, a URL in a command, git/gh, npm/pip, a connector, another machine) is a dot at its site, whether or
		   not a socket is open right now; a site only calls name is a node too (the 14 most recent). */
		const NET_MS = 20 * 60_000, seenCall = [];
		for (const a of d.agents) for (const c of a.calls) for (const nt of c.net || []) {
			const e = ends.get(nt.pk) || ends.get(nt.site || 'git remote'); if (!e) continue; /* a call is on the map as a place; it shows here only at a live connection to the same place */
			(e.calls ||= []).push({ a, c, nt, at: c.at || (c.open && a.awake ? now : a.lastAt || now - 6 * 3600_000) }); if (((c.open && a.awake) || (c.at && now - c.at < NET_MS)) && !e.users.some((q) => q.a === a)) e.users.push({ a, rx: 0, tx: 0, n: 0, pids: [], call: true }); /* a line to the chat only while the call is recent */
		}
		for (const e of ends.values()) { e.calls = (e.calls || []).sort((x, y) => y.at - x.at); e.last = e.calls[0]?.at || 0; e.fails = e.calls.filter((q) => q.c.err && now - q.at < 10 * 60_000); }
		/* and every site there ever was (Ben, 2026-11-19: "should be all time cumulative with a long fading tail"): the server's
		   ledger (d.sites: calls, failures, first and last time, latest links, per site, for good). A site nothing has called
		   lately stays on the band, fading with the time since its last call: full for the first minutes, a bit over half after
		   forty minutes, about 0.4 after two hours, 0.3 after five, and a fifth (the floor) from about half a day on. The band holds the 26 most recent call-only sites. */
		for (const st of d.sites || []) { const e = ends.get(st.pk) || ends.get(st.site); if (!e) continue; e.all = st; if (st.last > e.last) e.last = st.last; } /* older sites are on the map (above) */
		for (const e of ends.values()) { const age = e.n || !e.last ? 0 : Math.max(0, now - e.last); e.fadeA = e.n ? 1 : Math.max(.2, Math.min(1, 1.15 / (1 + Math.pow(age / 2_400_000, .55)))); }
		{ const extra = [...ends.values()].filter((e) => e.only).sort((x, y) => y.last - x.last).slice(26); for (const e of extra) ends.delete(e.key); }
		/* history, kept by the page while it is open: bytes a second per site (the last five minutes) and running totals,
		   per site and per chat at that site */
		{ const H = (M.netHist ||= new Map()), fresh = now !== M.netAt, dts = M.netAt ? Math.min(10, Math.max(0, (now - M.netAt) / 1000)) : 0; M.netAt = now;
			if (!fresh) for (const e of ends.values()) e.hist = H.get(e.key) || null; else { /* a redraw of the same data (a click, a slider) adds no sample */
			for (const e of ends.values()) { let hh2 = H.get(e.key); if (!hh2) H.set(e.key, hh2 = { s: [], rx: 0, tx: 0, by: new Map(), since: now }); hh2.s.push(e.rx + e.tx); if (hh2.s.length > 150) hh2.s.shift(); hh2.rx += e.rx * dts; hh2.tx += e.tx * dts; for (const u of e.users) { const b = hh2.by.get(u.a.id) || { rx: 0, tx: 0 }; b.rx += u.rx * dts; b.tx += u.tx * dts; hh2.by.set(u.a.id, b); } e.hist = hh2; }
			for (const [k, v] of H) if (!ends.has(k)) { v.s.push(0); if (v.s.length > 150) v.s.shift(); if (now - v.since > 3600_000 && !v.s.some(Boolean)) H.delete(k); } } }
		const order = [...ends.values()].sort((x, y) => Number(y.lan) - Number(x.lan) || (x.group || '').localeCompare(y.group || '') || (x.name < y.name ? -1 : 1)), old = M.ends || new Map();
		/* clusters side by side: one slot of gap between two clusters; a cluster of two or more is named over its first node */
		const slot = []; { let k = 0; order.forEach((e, i) => { if (i && (e.group || e.key) !== (order[i - 1].group || order[i - 1].key)) k += 1; slot.push(k++); }); }
		const slots = (slot.at(-1) ?? 0) + 1; M.endGroups = [];
		order.forEach((e, i) => { const g = e.group || e.key; if (!i || g !== (order[i - 1].group || order[i - 1].key)) M.endGroups.push({ name: g, first: e, n: 0, web: e.web }); M.endGroups.at(-1).n++; });
		order.forEach((e, i) => { e.tx0 = w * (slot[i] + 1) / (slots + 1); e.ty0 = 20 + (order.length > 16 ? (i % 3) * 15 : order.length > 7 && i % 2 ? 16 : 0); const was = old.get(e.key); e.x = was ? was.x : e.tx0; e.y = was ? was.y : -10; });
		M.ends = new Map(order.map((e) => [e.key, e]));
	}
	M.links = []; M.all = [...M.files.values()]; M.all.forEach((p, i) => { p.i = i; }); M.tris = []; M.edges = [];
	M.pulses = M.pulses.filter((pl) => { const g = pl.path.at(-1); return g.tool ? true : M.files.get(g.key) === g; });
}
// each file eases to its place in its constellation; any two that crowd each other step apart
function drift(dt) {
	const F = M.all, MIN = 15 * S.sats / 1.8;
	for (const p of F) { p.fx = (p.ax - p.tx) * 1.25; p.fy = (p.ay - p.ty) * 1.25; }
	for (let i = 0; i < F.length; i++) for (let j = i + 1; j < F.length; j++) {
		const a = F[i], b = F[j], dx = b.tx - a.tx, dy = b.ty - a.ty; if (Math.abs(dx) > MIN || Math.abs(dy) > MIN) continue;
		const dd = Math.hypot(dx, dy) || .01; if (dd >= MIN) continue;
		const f = (1 - dd / MIN) * 80, ux = dd > .02 ? dx / dd : Math.cos(a.ph), uy = dd > .02 ? dy / dd : Math.sin(a.ph);
		a.fx -= ux * f; a.fy -= uy * f; b.fx += ux * f; b.fy += uy * f;
	}
	for (const p of F) {
		p.tx = Math.max(8, Math.min(M.w - 8, p.tx + Math.max(-220, Math.min(220, p.fx)) * dt)); p.ty = Math.max(8, Math.min(M.h - 8, p.ty + Math.max(-220, Math.min(220, p.fy)) * dt));
		const r = S.rects.get(p.full); if (r && r.p === p) { r.x = p.tx; r.y = p.ty; }
	}
}
const meshPath = (from, goal) => [goal]; // a call runs straight from its agent to the file
const ring = (x, y, r0, r1, color, dur = 700, width = 1.6, delay = 0) => M.rings.push({ x, y, r0, r1, color, dur, width, t0: performance.now() + delay });
function spark(A, color, speed, life, kind) {
	if (M.parts.length > 800) return;
	const an = Math.random() * 6.283;
	M.parts.push({ x: A.x + Math.cos(an) * 6, y: A.y + Math.sin(an) * 6, vx: Math.cos(an) * speed, vy: Math.sin(an) * speed, life, age: 0, color, kind });
}
/* a new tool call becomes a pulse (or, with no file to go to, a motion at the agent) */
function sparks(d) {
	const fresh = [];
	for (const a of d.agents) for (const c of a.calls) { if (S.seen.has(c.id)) continue; S.seen.add(c.id); if (!S.first) fresh.push([a, c]); }
	if (S.seen.size > 6000) S.seen = new Set([...S.seen].slice(-3000));
	if (REDUCED.matches) return;
	fresh.slice(0, 16).forEach(([a, c], i) => {
		const A = M.agents.get(c.by ? `s:${a.id}:${c.by}` : 'a:' + a.id) || M.agents.get('a:' + a.id) || S.pos.get('a:' + a.id); if (!A) return;
		const t = a.touches.find((x) => x.call === c.id), goal = t && S.rects.get(t.path)?.p, color = KCOL[c.kind] || KCOL.other, delay = i * 110;
		M.launched++;
		const dot = !c.by && M.tools?.get(a.id)?.find((q) => q.tool === toolKey(c));
		if (goal) { const path = dot ? [dot, goal] : [goal]; M.pulses.push({ path, from: { x: A.x, y: A.y }, kind: c.kind, color, t0: performance.now() + delay, dur: 380 + 140 * path.length }); return; }
		if (dot) M.pulses.push({ path: [dot], from: { x: A.x, y: A.y }, kind: c.kind, color, t0: performance.now() + delay, dur: 320 });
		if (c.kind === 'command') { for (let k = 0; k < 16; k++) spark(A, color, 60 + Math.random() * 90, .5 + Math.random() * .4); ring(A.x, A.y, 4, 30, color, 450, 2, delay); }
		else if (c.kind === 'web') { for (let k = 0; k < 5; k++) M.parts.push({ x: A.x, y: A.y, vx: (Math.random() - .5) * 60, vy: -(190 + Math.random() * 120), life: 1.3, age: -delay / 1000 - k * .06, color, kind: 'streak' }); }
		else if (c.kind === 'agent') { ring(A.x, A.y, 6, 52, color, 900, 2.2, delay); ring(A.x, A.y, 6, 34, color, 900, 1.2, delay + 160); }
		else ring(A.x, A.y, 5, c.kind === 'ask' ? 40 : 24, color, 700, 1.4, delay);
	});
}
function arrive(pl) {
	const g = pl.path.at(-1), x = g.dx ?? g.tx, y = g.dy ?? g.ty, c = pl.color;
	g.flash = 1; g.fcol = c;
	if (g.tool) { ring(x, y, 2, 11, c, 420, 1.6); return; }
	if (pl.kind === 'read') ring(x, y, 26, 3, c, 650, 1.4);
	else if (pl.kind === 'edit') ring(x, y, 3, 20, c, 520, 2.6);
	else if (pl.kind === 'write') { ring(x, y, 3, 24, c, 560, 2.6); ring(x, y, 3, 38, c, 800, 1.2, 120); }
	else if (pl.kind === 'search') { ring(x, y, 6, 120, c, 1300, 1); ring(x, y, 6, 70, c, 1000, 1, 150); }
	else ring(x, y, 3, 18, c, 600, 1.6);
}
const rate = (bytes, max) => bytes > 0 ? Math.min(max, Math.log10(1 + bytes / 500) * max / 4) : 0; // bytes/s to things per second, gently
/* Keeping up (Ben, 2026-11-18: "it is really laggy"): drawing is bound by pixels (a few hundred long lines over a
   full-window canvas at twice the resolution), so the page watches its own frame times and, when two windows of 40 frames
   in a row average over 24 ms, steps down for good: canvas resolution 2x -> 1.5x -> 1x (and the characters lose their
   shadows and glow), then every other frame. ?q=0..3 fixes the level. */
const Q = { lvl: 0, acc: 0, n: 0, slow: 0, f: 0, fixed: false, ms: 0 }, SLOW_MS = [30, 60, 140, 400], L = { t: 0, vkey: '', hk: '' };
cv0.id = 'mesh0'; cv0.setAttribute('aria-hidden', 'true'); cv.before(cv0);
try { localStorage.removeItem('viz-q'); const k = JSON.parse(localStorage.getItem(QKEY) || 'null'); if (k && Date.now() - k.at < 6 * 3600_000) { Q.lvl = Math.max(0, Math.min(3, k.lvl | 0)); document.body.classList.toggle('lite', Q.lvl > 0); } } catch {}
{ const q = new URLSearchParams(location.search).get('q'); if (q != null && q !== '') { Q.lvl = Math.max(0, Math.min(3, Number(q) || 0)); Q.fixed = true; document.body.classList.toggle('lite', Q.lvl > 0); } }
function frame(t) {
	if (PAUSED) { RAF = 0; return; }
	RAF = requestAnimationFrame(frame);
	/* slow means under about 20 frames a second: Safari in Low Power Mode (and some displays) run at 30, which is not a reason to
	   step down (Ben, 2026-11-18: at the old 24 ms limit his Air went to the lowest level and the map moved every 1.5 s). Ten good
	   seconds in a row step back up, once; a second fall stays. */
	{ const raw = Math.min(1000, t - (Q.t || t)); Q.t = t; if (raw > 0 && !document.hidden) { Q.acc += raw; Q.n++; } if (Q.acc >= 1000) { Q.ms = Q.acc / Q.n; Q.slow = Q.ms > 50 ? Q.slow + 1 : 0; Q.good = Q.ms < 40 ? (Q.good || 0) + 1 : 0; Q.acc = 0; Q.n = 0; let ch = false;
		if (Q.slow >= 2 && Q.lvl < 3 && !Q.fixed) { Q.lvl++; Q.slow = 0; if (Q.rose) Q.stay = true; ch = true; } else if (Q.good >= 10 && Q.lvl > 0 && !Q.fixed && !Q.stay) { Q.lvl--; Q.good = 0; Q.rose = true; ch = true; }
		if (ch) { document.body.classList.toggle('lite', Q.lvl > 0); try { localStorage.setItem(QKEY, JSON.stringify({ lvl: Q.lvl, at: Date.now() })); } catch {} } } }
	if (Q.lvl >= 3 && (Q.f++ & 1)) return;
	const dpr = Math.min(Q.lvl >= 2 ? 1 : Q.lvl === 1 ? 1.5 : 2, devicePixelRatio || 1), w = M.w, hh = M.h, dt = Math.min(Q.lvl >= 3 ? .1 : .05, (t - (M.last || t)) / 1000), still = REDUCED.matches;
	M.last = t;
	if (!w || !hh) return;
	const dn = dens();
	if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(hh * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(hh * dpr); }
	cx.setTransform(dpr, 0, 0, dpr, 0, 0); cx.clearRect(0, 0, w, hh);
	cx.setTransform(dpr * V.z, 0, 0, dpr * V.z, dpr * V.x, dpr * V.y);
	glideChars(dt); hlChars();
	// the agents, as the canvas knows them: eased towards where their characters stand
	const live = new Set(), ags = [];
	for (const a of S.data?.agents || []) {
		const list = [['a:' + a.id, a, null], ...a.subagents.map((sb) => [`s:${a.id}:${sb.id}`, a, sb])];
		for (const [key, ag, sb] of list) {
			const p = S.pos.get(key); if (!p) continue; live.add(key);
			let A = M.agents.get(key); if (!A) { A = { x: p.x, y: p.y, acc: 0, io: 0, rx: 0, tx: 0 }; M.agents.set(key, A); }
			A.x = p.x; A.y = p.y; /* already glided */
			Object.assign(A, { fade: fadeOf(ag, S.data.now), hue: hueOf(ag.id, ag.mark), sub: Boolean(sb), awake: ag.awake, cpu: sb ? .12 : cpuFrac(ag.cpu), ram: sb ? .04 : ramFrac(ag.ram), tools: sb || !ag.cpu ? 0 : Math.min(1, (ag.cpuTools || 0) / ag.cpu), a: ag, seed: frac(key) });
			ags.push(A);
		}
	}
	for (const key of M.agents.keys()) if (!live.has(key)) M.agents.delete(key);
	if (!still) drift(dt);
	// where every vertex is drawn now: easing to its place, breathing, pushed aside by mass, trembling near work
	for (const p of M.all) {
		p.x += (p.tx - p.x) * Math.min(1, dt * 4); p.y += (p.ty - p.y) * Math.min(1, dt * 4);
		let x = p.x, y = p.y, glow = 0, ghue = 0;
		if (!still) { const amp = p.lat ? 2.4 : 1.1; x += Math.sin(t * .00055 + p.ph) * amp; y += Math.cos(t * .00047 + p.ph * 1.7) * amp; }
		for (const A of ags) {
			if (A.sub) continue;
			const R = (54 + 120 * A.ram) * (A.awake ? 1 : .5), ddx = x - A.x, ddy = y - A.y, dd = Math.hypot(ddx, ddy);
			if (dd < R && dd > .01) {
				const k = 1 - dd / R, push = k * k * (3 + 8 * A.ram) + (still ? 0 : Math.sin(t * .021 + p.ph * 3) * A.cpu * 2.2 * k);
				x += ddx / dd * push; y += ddy / dd * push;
				const g = k * k * (A.awake ? .16 + .5 * A.cpu : .1 * A.fade); if (g > glow) { glow = g; ghue = A.hue; }
			}
		}
		p.dx = x; p.dy = y;
		p.flash = Math.max(0, p.flash - dt * .9);
		const own = p.lat ? 0 : (p.st.heat || 0) * 1.5;
		if (own >= glow) { p.heat = own; p.hue = p.st?.hue ?? ghue; } else { p.heat = glow; p.hue = ghue; }
	}
	const names0 = document.body.classList.contains('labels');
	// the compass at the rim: one arc per project (dashed for places elsewhere), named when names are on
	{
		const rx = w / 2 - 5, ry = hh / 2 - 5, on = document.body.classList.contains('labels');
		for (const g of M.compass || []) {
			// no outline round the page (Ben, 2026-11-18: "I don't like the outlined elipse"): the project names alone, when names are on
			if (on && g.a1 - g.a0 > .12) { const m = (g.a0 + g.a1) / 2, lx = w / 2 + Math.cos(m) * (rx - 10), ly = hh / 2 + Math.sin(m) * (ry - 10); cx.fillStyle = g.web ? 'rgba(196,167,245,.75)' : g.far ? 'rgba(217,179,140,.75)' : 'rgba(235,232,227,.6)'; cx.font = '10px "Geist Mono", ui-monospace, monospace'; cx.textBaseline = 'middle'; cx.textAlign = Math.cos(m) > .25 ? 'right' : Math.cos(m) < -.25 ? 'left' : 'center'; cx.fillText(clipT(g.name, 22), lx, ly); cx.textAlign = 'left'; }
		}
	}
	// each constellation: two faint orbits (just now / a while ago), then a spoke from the agent to every file of its own
	for (const [id, sl] of M.slots || []) {
		const A = M.agents.get('a:' + id); if (!A) continue;
		cx.strokeStyle = `hsla(${sl.hue},60%,62%,${.1 * sl.fade})`; cx.setLineDash([2, 5]);
		// (no orbit outlines: Ben, 2026-11-18, twice: "I don't like the outlined ellipse")
		cx.setLineDash([]);
	}
	M.callDots = []; M.callPos = new Map();
	for (const [id, sl] of M.slots || []) {
		const A = M.agents.get('a:' + id); if (!A || !sl.tools?.length || sl.fade < .25) continue;
		const rT = (38 + 17 * A.ram) * (.72 + .28 * sl.fade), al = sl.fade;
		for (const g of sl.arcs) { cx.strokeStyle = g.hue == null ? `rgba(235,232,227,${.3 * al})` : `hsla(${g.hue},55%,66%,${.55 * al})`; cx.lineWidth = 1.5; cx.beginPath(); cx.arc(A.x, A.y, rT, g.a0 + .04, Math.max(g.a0 + .06, g.a1 - .04)); cx.stroke();
			if ((names0 || M.hoverTool?.own === sl || M.hoverCall?.tl.own === sl) && g.provider !== 'Claude Code') { const m = (g.a0 + g.a1) / 2; cx.fillStyle = `rgba(235,232,227,${.7 * al})`; cx.font = '9px "Geist Mono", ui-monospace, monospace'; cx.textBaseline = 'middle'; cx.textAlign = Math.cos(m) < 0 ? 'right' : 'left'; cx.fillText(clipT(g.provider, 18), A.x + Math.cos(m) * (rT + 9), A.y + Math.sin(m) * (rT + 9)); cx.textAlign = 'left'; } }
		cx.lineWidth = 1;
		for (const tl of sl.tools) {
			tl.flash = Math.max(0, (tl.flash || 0) - dt * 1.4); tl.dx = A.x + Math.cos(tl.an) * rT; tl.dy = A.y + Math.sin(tl.an) * rT;
			const r = Math.min(4.2, 1.7 + .55 * Math.log2(1 + tl.n)) + tl.flash * 2.5;
			cx.globalAlpha = Math.min(1, (.55 + (tl.open ? .45 : 0) + tl.flash) * al); cx.fillStyle = KCOL[tl.kind] || KCOL.other; cx.beginPath(); cx.arc(tl.dx, tl.dy, r, 0, 6.283); cx.fill();
			if (tl.open && !still) { cx.strokeStyle = KCOL[tl.kind] || KCOL.other; cx.globalAlpha = (1 - (t % 900) / 900) * al; cx.beginPath(); cx.arc(tl.dx, tl.dy, r + 2 + (t % 900) / 900 * 7, 0, 6.283); cx.stroke(); }
			if (tl === M.hoverTool) { cx.globalAlpha = 1; cx.strokeStyle = '#ebe8e3'; cx.beginPath(); cx.arc(tl.dx, tl.dy, r + 3, 0, 6.283); cx.stroke(); }
			cx.globalAlpha = 1;
			/* every call is a dot of its own (Ben, 2026-11-18: "calls should be shown as dots"): they gather just outside their
			   tool's dot, the newest in the middle, in the call's colour, fading over six minutes; a running one is larger
			   and pulses, a failed one has a red rim. A burst of calls is a visible cluster by tool, and so by provider. */
			const nC = tl.calls.length, ux = Math.cos(tl.an), uy = Math.sin(tl.an), cr = rT + 11 + 2.4 * Math.sqrt(nC), bx = A.x + ux * cr, by = A.y + uy * cr, zs = Math.sqrt(V.z);
			tl.calls.forEach((c, k) => {
				const rr = 3.3 * Math.sqrt(k + .2) / zs, an = k * 2.39996 + tl.an, x = bx + Math.cos(an) * rr, y = by + Math.sin(an) * rr, u = Math.min(1, Math.max(0, (S.data.now - c.at) / dn.callMs)), live = c.open && sl.a.awake;
				const took = live ? S.data.now - c.at : c.dur, big = took > 0 ? Math.min(2.6, Math.log10(1 + took / 1000) * 1.5) : 0; // a slow call is a bigger dot
				const rd = (live ? 2.6 + big + (still ? 0 : .7 * Math.sin(t * .012 + k)) : 1.7 + big) / zs;
				cx.globalAlpha = (live ? 1 : .2 + .8 * (1 - u) ** 1.5) * al; cx.fillStyle = KCOL[c.kind] || KCOL.other; cx.beginPath(); cx.arc(x, y, rd, 0, 6.283); cx.fill();
				if (c.err) { cx.strokeStyle = KCOL.ask; cx.lineWidth = 1.1 / zs; cx.beginPath(); cx.arc(x, y, rd + 1.3 / zs, 0, 6.283); cx.stroke(); cx.lineWidth = 1; }
				if (c === M.hoverCall?.c) { cx.globalAlpha = 1; cx.strokeStyle = '#ebe8e3'; cx.beginPath(); cx.arc(x, y, rd + 2.5 / zs, 0, 6.283); cx.stroke(); }
				M.callDots.push({ c, x, y, tl }); M.callPos.set(c.id, { x, y });
			});
			cx.globalAlpha = 1;
		}
	}
	M.netDots = [];
	if (M.ends?.size) {
		const zs = Math.sqrt(V.z), d0now = S.data?.now || Date.now(); M.beads ||= [];
		// a cluster of two or more is named over its first node (Google, Microsoft, work-mac …)
		cx.font = `${9 / zs}px "Geist Mono", ui-monospace, monospace`; cx.textBaseline = 'bottom'; cx.textAlign = 'left';
		for (const g of M.endGroups || []) if (g.n > 1 && g.first.x != null) { cx.fillStyle = g.web ? 'rgba(196,167,245,.6)' : 'rgba(217,179,140,.6)'; cx.fillText(clipT(g.name, 16), g.first.x - 6 / zs, g.first.y - 14 / zs); }
		for (const e of M.ends.values()) { e.x += (e.tx0 - e.x) * Math.min(1, dt * 3); e.y += (e.ty0 - e.y) * Math.min(1, dt * 3); e.flows = []; }
		for (const e of M.ends.values()) for (const u of e.users) {
			const A = M.agents.get('a:' + u.a.id); if (!A) continue;
			const sat = u.pids.map((pid) => A.sat?.get(pid)).find((q) => q && !q.gone && q.x != null), sx = sat ? sat.x : A.x, sy = sat ? sat.y : A.y;
			const mx = (sx + e.x) / 2 + (e.x - sx) * .08, my = Math.min(sy, e.y) + Math.abs(sy - e.y) * .28, bytes = u.rx + u.tx, hot = bytes > 0 ? Math.min(1, Math.log10(1 + bytes / 200) / 4) : 0;
			const f = { e, u, sx, sy, mx, my, key: e.key + '|' + u.a.id }; e.flows.push(f);
			cx.strokeStyle = hot ? `rgba(196,167,245,${.16 + .5 * hot})` : `rgba(235,232,227,${e.lan ? .05 : .08})`; cx.lineWidth = (.8 + 1.5 * hot) / zs;
			cx.beginPath(); cx.moveTo(sx, sy); cx.quadraticCurveTo(mx, my, e.x, e.y); cx.stroke();
			if (!still) { // beads: out along the line, in against it
				const st = (M.flowAcc ||= new Map()), acc = st.get(f.key) || { tx: 0, rx: 0 }; st.set(f.key, acc);
				acc.tx += dt * rate(u.tx, 6); acc.rx += dt * rate(u.rx, 6);
				while (acc.tx >= 1) { acc.tx--; if (M.beads.length < 400) M.beads.push({ k: f.key, u: 0, dir: 1, sp: .5 + Math.random() * .35 }); }
				while (acc.rx >= 1) { acc.rx--; if (M.beads.length < 400) M.beads.push({ k: f.key, u: 1, dir: -1, sp: .5 + Math.random() * .35 }); }
			}
		}
		cx.lineWidth = 1;
		const flowBy = new Map(); for (const e of M.ends.values()) for (const f of e.flows) flowBy.set(f.key, f);
		M.beads = M.beads.filter((b) => { const f = flowBy.get(b.k); if (!f) return false; b.u += b.dir * b.sp * dt; if (b.u < 0 || b.u > 1) return false; const v = b.u, w1 = 1 - v, x = w1 * w1 * f.sx + 2 * w1 * v * f.mx + v * v * f.e.x, y = w1 * w1 * f.sy + 2 * w1 * v * f.my + v * v * f.e.y; cx.fillStyle = b.dir > 0 ? KCOL.web : '#9fd8ff'; cx.beginPath(); cx.arc(x, y, 1.9 / zs, 0, 6.283); cx.fill(); return true; });
		for (const e of M.ends.values()) {
			const bytes = e.rx + e.tx, hot = bytes > 0 ? Math.min(1, Math.log10(1 + bytes / 200) / 4) : 0, r = (e.lan ? 3.2 : 4.2 + 4 * hot) / zs, on = e === M.hoverEnd, fa = on ? 1 : e.fadeA ?? 1;
			cx.globalAlpha = fa;
			// the same marks as the map's places: a violet globe for the web, a sand-coloured screen for a machine on the network
			const col = e.lan ? PLACE_COL.away : PLACE_COL.web;
			cx.fillStyle = e.lan ? `rgba(217,179,140,${.14 + .4 * hot})` : `rgba(196,167,245,${.2 + .5 * hot})`; cx.strokeStyle = on ? '#ebe8e3' : col; cx.lineWidth = 1.2 / zs;
			cx.beginPath(); cx.arc(e.x, e.y, r * 1.9, 0, 6.283); cx.fill();
			shape(cx, e.lan ? 'away' : 'web', e.x, e.y, r); cx.stroke(); cx.globalAlpha = 1;
			if (e.fails?.length) { cx.strokeStyle = KCOL.ask; cx.lineWidth = 1.6 / zs; cx.beginPath(); cx.arc(e.x, e.y, r + 3 / zs, 0, 6.283); cx.stroke(); } // a call here failed in the last ten minutes
			// its calls: a row of dots above it, newest in the middle... newest first from the left; the kind's colour, red when it failed, a ring while it runs
			{ const list = (e.calls || []).slice(0, 9), n0 = list.length; list.forEach((q, i) => { const x = e.x + (i - (n0 - 1) / 2) * 7 / zs, y = e.y - r - 6 / zs, age = Math.max(0, d0now - q.at), live = q.c.open && q.a.awake, hov = Boolean(M.hoverNet) && M.hoverNet.c.id === q.c.id && M.hoverNet.a.id === q.a.id && M.hoverNet.nt.what === q.nt.what;
				cx.globalAlpha = live ? 1 : Math.max(.22, Math.min(1, 1.1 / (1 + Math.pow(age / 1_200_000, .6)))); /* a long tail: half after an hour or so, never gone */ cx.fillStyle = q.c.err ? KCOL.ask : KCOL[q.c.kind] || KCOL.other; cx.beginPath(); cx.arc(x, y, (hov ? 3.2 : 2.3) / zs, 0, 6.283); cx.fill();
				if (live && !still) { cx.strokeStyle = cx.fillStyle; cx.globalAlpha = 1 - (t % 900) / 900; cx.lineWidth = 1 / zs; cx.beginPath(); cx.arc(x, y, (3 + (t % 900) / 900 * 5) / zs, 0, 6.283); cx.stroke(); }
				cx.globalAlpha = 1; M.netDots.push({ x, y, q, e });
				if (hov) { const A = M.agents.get('a:' + q.a.id), from = M.callPos.get(q.c.id) || A; if (from) { cx.strokeStyle = cx.fillStyle; cx.globalAlpha = .7; cx.lineWidth = 1.2 / zs; cx.beginPath(); cx.moveTo(from.x, from.y); cx.lineTo(x, y); cx.stroke(); cx.globalAlpha = 1; } } }); }
			if (names0 || on || hot > .25 || (e.only && e.last && d0now - e.last < 60_000)) { cx.fillStyle = `rgba(235,232,227,${on ? .9 : .55 * Math.max(.45, fa)})`; cx.font = `${9.5 / zs}px "Geist Mono", ui-monospace, monospace`; cx.textAlign = 'center'; cx.textBaseline = 'top'; cx.fillText(clipT(e.name, 22), e.x, e.y + r + 3 / zs); cx.textAlign = 'left'; cx.textBaseline = 'middle'; }
		}
		cx.lineWidth = 1;
	}
	{
		for (const nd of M.tree || []) { // where each folder node is: the hub its files are spread around; a folder of folders sits in the middle of them
			let sx = 0, sy = 0, n = 0; if (nd.hub) { sx = nd.hub.x; sy = nd.hub.y; n = 1; } else for (const k of nd.kids) if (k.x != null) { sx += k.x; sy += k.y; n++; }
			if (!n) continue; const tx = sx / n, ty = sy / n; if (nd.x == null) { nd.x = tx; nd.y = ty; } else { nd.x += (tx - nd.x) * Math.min(1, dt * 5); nd.y += (ty - nd.y) * Math.min(1, dt * 5); }
		}
	}
	/* The slow layer (Ben, 2026-11-18: "still under one frame per second on his MacBook Air"): the folder tree, every line
	   to a file and the file dots are most of the drawing and hardly move, so they live on their own canvas under the main
	   one and are redrawn a few times a second (SLOW_MS by quality level; at once when the view, the size or the hover
	   changes); the browser composites the two. Each line is its own short stroke: one big self-crossing path is what
	   some rasterizers handle worst. */
	const vkey = [V.z, V.x, V.y, w, hh, dpr, S.tree, names0, S.sats, S.density].join('|'), hk = (M.hover?.key || '') + '|' + (M.hoverDir?.key || '') + '|' + (M.hoverAgent || '') + '|' + (S.sel || '');
	if (!L.t || t - L.t >= SLOW_MS[Q.lvl] || L.vkey !== vkey || L.hk !== hk) {
		L.t = t; L.vkey = vkey; L.hk = hk; L.n = (L.n || 0) + 1; const cx = cx0;
		if (cv0.width !== cv.width || cv0.height !== cv.height) { cv0.width = cv.width; cv0.height = cv.height; }
		cx.setTransform(dpr, 0, 0, dpr, 0, 0); cx.clearRect(0, 0, w, hh); cx.setTransform(dpr * V.z, 0, 0, dpr * V.z, dpr * V.x, dpr * V.y);
		const zs = Math.sqrt(V.z); cx.lineWidth = 1 / zs;
		if (S.tree) {
			if (dn.treeFiles) { cx.strokeStyle = `rgba(235,232,227,${.085 * dn.tree})`; for (const nd of M.tree || []) if (nd.x != null && nd.files.length) { cx.beginPath(); for (const fp of nd.files) if (fp.dx != null) { cx.moveTo(nd.x, nd.y); cx.lineTo(fp.dx, fp.dy); } cx.stroke(); } }
			cx.strokeStyle = `rgba(235,232,227,${.17 * dn.tree})`; cx.lineWidth = 1.2 / zs; for (const nd of M.tree || []) if (nd.x != null && nd.parent?.x != null) { cx.beginPath(); cx.moveTo(nd.x, nd.y); cx.lineTo(nd.parent.x, nd.parent.y); cx.stroke(); }
		}
		cx.fillStyle = '#1c1b19'; cx.strokeStyle = 'rgba(235,232,227,.5)'; cx.lineWidth = 1.1 / zs; cx.beginPath();
		for (const nd of M.tree || []) { if (nd.x == null || !(S.tree || nd.files.length)) continue; const q = (nd.kids.length ? 3.2 : 2.4) / zs; cx.rect(nd.x - q, nd.y - q, 2 * q, 2 * q); }
		cx.fill(); cx.stroke();
		for (const nd of M.tree || []) {
			if (nd.x == null || !(S.tree || nd.files.length)) continue; const q = (nd.kids.length ? 3.2 : 2.4) / zs;
			if (nd === M.hoverDir) { cx.strokeStyle = '#ebe8e3'; cx.strokeRect(nd.x - q, nd.y - q, 2 * q, 2 * q); }
			if (names0 || nd === M.hoverDir) { cx.fillStyle = 'rgba(235,232,227,.6)'; cx.font = `${9.5 / zs}px "Geist Mono", ui-monospace, monospace`; cx.textBaseline = 'middle'; cx.fillText(clipT(nd.name, 24) + '/', nd.x + q + 4 / zs, nd.y); }
		}
		cx.lineWidth = 1;
	const HL = hlSet();
	const owned = new Set(), trunks = new Map(), lines = new Map(), zl = Math.sqrt(V.z),
		seg = (col, al, lw, dk, x0, y0, x1, y1) => { const a = Math.round(Math.min(1, al) * 12) / 12; if (a <= 0) return; const k = col + '|' + a + '|' + Math.round(lw * zl * 3) + '|' + dk; let bk = lines.get(k); if (!bk) lines.set(k, bk = { col, al: a, lw: Math.round(lw * zl * 3) / 3 / zl, dk, pts: [] }); bk.pts.push(x0, y0, x1, y1); };
	for (const p of M.all) for (const o of p.own) {
		const A = M.agents.get('a:' + o.id); if (!A) continue;
		// the line says what that chat last did to the file (Ben: "line should indicate action type also"): the action's
		// colour; solid and heavier for a change (edit, write), dashed for a look (read, search), dotted for a command
		if (o.proc && A.sat?.get(o.proc)?.x != null && !A.sat.get(o.proc).gone) continue; // held open by one of its processes: the line runs agent -> process -> file, drawn with the satellites (Ben: "the lines from the files that are also attached to processes are redundant")
		/* and how strong the tie is (Ben, 2026-11-19: "make the graph lines more prominent and based off of connection strength"):
		   `str` 0..1 from how often the chat touched the file and how much it changed there; with how recent that was (o.w)
		   it sets how thick and how solid the line is. A chat's one glance is a hairline, its main file a bold stroke. */
		const live = o.open, chg = o.kind === 'edit' || o.kind === 'write', str = Math.min(1, (Math.log2(1 + (o.n || 1)) + (chg ? 1.4 + .5 * Math.log2(1 + (o.lines || 0)) : 0)) / 7), conn = .55 * str + .45 * Math.min(1, o.w);
		const hot = HL ? HL.agents.has(o.id) && HL.files.has(p) : false, al = live ? .9 : Math.min(.95, (.2 + .72 * conn) * (.45 + .55 * o.fade)) + p.flash * .3;
		cx.strokeStyle = KCOL[o.kind] || KCOL.other; cx.globalAlpha = HL ? (hot ? 1 : Math.min(.1, al * .2)) : live ? (still ? .9 : .65 + .3 * Math.sin(t * .008 + p.ph)) : Math.min(1, al * dn.line); cx.lineWidth = ((live ? Math.max(2, .9 + 2.8 * str) : .8 + 2.8 * str) * (.5 + .5 * dn.line) * (hot ? 1.45 : 1) + (hot ? .5 : 0)) / Math.sqrt(V.z);
		const dk = chg ? 0 : o.kind === 'command' ? 1 : 2, col = cx.strokeStyle, al0 = cx.globalAlpha, lw0 = cx.lineWidth;
		const from = (o.call && M.callPos.get(o.call)) || A; // a file a command touched hangs off that command's own dot
		if (from !== A && !owned.has(o.call)) { owned.add(o.call); cx.save(); cx.setLineDash([]); cx.strokeStyle = KCOL.command; cx.globalAlpha = Math.max(.35, cx.globalAlpha); cx.lineWidth = 1.2 / Math.sqrt(V.z); cx.beginPath(); cx.moveTo(A.x, A.y); cx.lineTo(from.x, from.y); cx.stroke(); cx.restore(); } // and the command hangs off its owner (Ben: "a line should be drawn to the owner to the command")
		/* a file the chat touched itself hangs off its folder's node: one trunk chat -> folder (styled by the strongest thing
		   it did there), then a short branch folder -> file in the file's own action */
		const hub = from === A && p.node?.x != null ? p.node : null;
		if (hub) { const tk = o.id + '|' + hub.key, sc = (hot ? 100 : 0) + (live ? 10 : 0) + cx.globalAlpha + (chg ? .2 : 0), was = trunks.get(tk), sum = (was?.sum || 0) + str; if (!was || sc > was.sc) trunks.set(tk, { sc, A, hub, col, al: al0, lw: lw0, dk, sum }); else was.sum = sum; } /* the trunk to a folder carries all its branches: its width grows with their strengths together */
		seg(col, al0, lw0, dk, hub ? hub.x : from.x, hub ? hub.y : from.y, p.dx, p.dy); cx.globalAlpha = 1;
	}
	for (const tr of trunks.values()) seg(tr.col, tr.al, Math.max(tr.lw, (.8 + 2.8 * Math.min(1, tr.sum / 2.2)) * (.5 + .5 * dn.line) / zl), tr.dk, tr.A.x, tr.A.y, tr.hub.x, tr.hub.y);
	for (const bk of lines.values()) { cx.strokeStyle = bk.col; cx.globalAlpha = bk.al; cx.lineWidth = bk.lw; cx.setLineDash(bk.dk === 0 ? [] : bk.dk === 1 ? [1, 3] : [5, 4]); for (let i = 0; i < bk.pts.length; i += 4) { cx.beginPath(); cx.moveTo(bk.pts[i], bk.pts[i + 1]); cx.lineTo(bk.pts[i + 2], bk.pts[i + 3]); cx.stroke(); } }
	cx.globalAlpha = 1; cx.setLineDash([]);
	cx.lineWidth = 1;
	const names = document.body.classList.contains('labels');
	if (false) { for (const dr of []) if (dr.r.w > 60 && dr.r.h > 26) { cx.fillStyle = `rgba(235,232,227,${dr.depth === 1 ? .5 : .28})`; cx.fillText(clipT(dr.name.replace(/\/$/, ''), Math.floor(dr.r.w / 6.4)), dr.r.x + 6, dr.r.y + 3); } cx.textBaseline = 'middle'; }
	for (const p of M.all) {
		const st = p.st, r = (p.size + .6 + p.flash * 3) * (S.sats / 1.8) / Math.sqrt(V.z), bright = Math.min(1, .45 + st.heat * 2) * (p === M.hover ? 1 : p.histA ?? 1) * (HL && !HL.files.has(p) ? .3 : 1), who = st.hue == null ? 'rgba(235,232,227,.5)' : `hsla(${st.hue},72%,70%,${Math.min(1, .55 + st.heat * 2)})`;
		if (p.far) { cx.globalAlpha = bright * .9; cx.fillStyle = p.type === 'web' ? 'rgba(196,167,245,.15)' : 'rgba(217,179,140,.15)'; cx.beginPath(); cx.arc(p.dx, p.dy, r * 2, 0, 6.283); cx.fill(); } // a soft disc in its region's colour
		shape(cx, p.type, p.dx, p.dy, r);
		cx.globalAlpha = bright;
		if (p.far) { cx.strokeStyle = PLACE_COL[p.type] || KCOL.other; cx.lineWidth = 1.4; cx.stroke(); } // hollow, in its region's colour: a globe for the web, a screen for another machine or service
		else if (p.type === 'folder') { cx.strokeStyle = KCOL[st.kind] || KCOL.other; cx.lineWidth = 1.6; cx.stroke(); } // hollow: a folder
		else {
			if (p.mix.length < 2) { cx.fillStyle = p.mix[0]?.[1] || KCOL[st.kind] || KCOL.other; cx.fill(); }
			else { cx.save(); cx.clip(); const tot = p.mix.reduce((n, x) => n + x[0], 0); let a0 = -1.5708; for (const [n, col] of p.mix) { const a1 = a0 + n / tot * 6.283; cx.fillStyle = col; cx.beginPath(); cx.moveTo(p.dx, p.dy); cx.arc(p.dx, p.dy, r * 2.2, a0, a1); cx.closePath(); cx.fill(); a0 = a1; } cx.restore(); shape(cx, p.type, p.dx, p.dy, r); }
			cx.strokeStyle = who; cx.lineWidth = 1.1; cx.globalAlpha = 1; cx.stroke();
		}
		cx.globalAlpha = 1;
		if (p.rivals.length > 1) { const u = still ? .6 : .5 + .5 * Math.sin(t * .006 + p.ph); const g2 = cx.createRadialGradient(p.dx, p.dy, r, p.dx, p.dy, r + 11); g2.addColorStop(0, `rgba(240,106,106,${.5 * u})`); g2.addColorStop(1, 'rgba(240,106,106,0)'); cx.fillStyle = g2; cx.beginPath(); cx.arc(p.dx, p.dy, r + 11, 0, 6.283); cx.fill(); }
		if (p.fails) { cx.fillStyle = KCOL.ask; cx.beginPath(); cx.arc(p.dx + r * .9, p.dy - r * .9, Math.min(3, 1.5 + .5 * p.fails) / Math.sqrt(V.z), 0, 6.283); cx.fill(); }
		if (p.git) { const q = 1.9 / Math.sqrt(V.z), gx = p.dx - r * .95, gy = p.dy + r * .95; cx.beginPath(); cx.rect(gx - q, gy - q, 2 * q, 2 * q); if (p.git === '?') { cx.fillStyle = '#1c1b19'; cx.fill(); cx.strokeStyle = GIT_COL['?']; cx.lineWidth = 1 / Math.sqrt(V.z); cx.stroke(); } else { cx.fillStyle = GIT_COL[p.git] || GIT_COL.M; cx.fill(); cx.strokeStyle = '#1c1b19'; cx.lineWidth = .8 / Math.sqrt(V.z); cx.stroke(); } }
		cx.globalAlpha = 1; cx.lineWidth = 1;
		if (p.shared) { cx.strokeStyle = p.rivals.length > 1 ? KCOL.ask : 'rgba(235,232,227,.85)'; cx.lineWidth = 1.2; cx.beginPath(); cx.arc(p.dx, p.dy, r + 3.2, 0, 6.283); cx.stroke(); cx.lineWidth = 1; }
		if (st.open) { const u = still ? .5 : (t % 1300) / 1300; cx.strokeStyle = KCOL[st.kind] || '#fff'; cx.globalAlpha = 1 - u; cx.lineWidth = 1.6; cx.beginPath(); cx.arc(p.dx, p.dy, r + 3 + u * 12, 0, 6.283); cx.stroke(); cx.globalAlpha = 1; cx.lineWidth = 1; }
		if (p === M.hover || S.sel === 'p:' + p.full) { cx.strokeStyle = '#ebe8e3'; cx.lineWidth = 1.4; cx.beginPath(); cx.arc(p.dx, p.dy, r + 4, 0, 6.283); cx.stroke(); cx.lineWidth = 1; }
		if (names || p === M.hover) { cx.fillStyle = 'rgba(235,232,227,.72)'; cx.font = '9.5px "Geist Mono", ui-monospace, monospace'; cx.textBaseline = 'middle'; cx.fillText(clipT(p.n.name, 26), p.dx + r + 5, p.dy); }
	}
	}
	// RAM as mass (halo, motes), CPU as energy (sparks), disk and network as their own streams
	for (const A of ags) {
		const R = A.sub ? 13 : (20 + 62 * A.ram) * (.6 + .4 * A.fade), al = A.awake ? 1 : .7 * A.fade;
		const waits = !A.sub && A.a.state === 'requires_action', wu = waits ? (still ? .8 : .55 + .45 * Math.sin(t * .005)) : 0, hueC = waits ? 4 : A.hue, RR = waits ? R * 1.35 + 10 : R;
		const g = cx.createRadialGradient(A.x, A.y, 2, A.x, A.y, RR);
		g.addColorStop(0, `hsla(${hueC},${waits ? 85 : 72}%,62%,${(waits ? .55 * wu : .3) * al})`); g.addColorStop(.6, `hsla(${hueC},72%,60%,${(waits ? .22 * wu : .09) * al})`); g.addColorStop(1, `hsla(${hueC},72%,60%,0)`);
		cx.fillStyle = g; cx.beginPath(); cx.arc(A.x, A.y, RR, 0, 6.283); cx.fill();
		if (!A.sub && A.a.working && A.a.since) { // how long this turn has run: a filled wedge, once round in ten minutes, a second layer after that
			const turn = Math.max(0, S.data.now - A.a.since) / 600_000, rw = Math.max(26, R * .62);
			for (let lap = 0; lap < Math.min(3, Math.ceil(turn)); lap++) { const f = Math.min(1, turn - lap); cx.fillStyle = `hsla(${A.hue},70%,66%,${.13 + .05 * lap})`; cx.beginPath(); cx.moveTo(A.x, A.y); cx.arc(A.x, A.y, rw + lap * 5, -1.5708, -1.5708 + f * 6.283); cx.closePath(); cx.fill(); }
		}
		if (A.sub) continue;
		// (no ring round the halo either; CPU shows as sparks, gait and tremor)
		// its child processes (Ben, 2026-11-18: "can children processes be given visualization too?"): satellites. Size is the
		// process's memory, orbit speed its CPU, the ring it rides how deep under claude it is; a thread runs to each file it holds open.
		A.sat ||= new Map(); const liveK = new Set();
		for (const k of A.a.kids || []) {
			liveK.add(k.pid); let sg = A.sat.get(k.pid); if (!sg) { sg = { an: frac('k' + k.pid) * 6.283, born: t, k }; A.sat.set(k.pid, sg); } sg.k = k; sg.gone = 0;
		}
		for (const [pid, sg] of A.sat) {
			if (!liveK.has(pid)) { sg.gone ||= t; if (t - sg.gone > 700) { A.sat.delete(pid); continue; } }
			const k = sg.k, kc = cpuFrac(k.cpu), grow = Math.min(1, (t - sg.born) / 400) * (sg.gone ? 1 - (t - sg.gone) / 700 : 1), quiet = !k.cpu && k.age > 60;
			if (!still) sg.an += dt * (.12 + 3.4 * kc) * (pid % 2 ? 1 : -1);
			const rr = R * (.92 + .3 * Math.min(3, k.depth || 1)) + 6 + 5 * (S.sats - 1), x = A.x + Math.cos(sg.an) * rr, y = A.y + Math.sin(sg.an) * rr * .9, r = (1.6 + 6 * Math.min(1, Math.sqrt(k.rss / 2 ** 30))) * grow * S.sats;
			sg.x = x; sg.y = y; sg.r = r; sg.A = A;
			// the CPU a process burns flies off that process's own satellite (Ben, 2026-11-18: "cpu particles should come from
			// their respective process sattelites"), at a rate and speed that follow ITS share
			if (!still && A.awake && !sg.gone && kc > 0) { sg.acc = (sg.acc || 0) + dt * kc * 52; while (sg.acc >= 1) { sg.acc--; spark(sg, KCOL.command, 22 + 95 * kc * (.5 + Math.random()), .6 + Math.random() * .7); } }
			if ((k.files || []).some((f) => S.rects.get(f)?.p?.dx != null)) { cx.strokeStyle = `rgba(169,207,142,${quiet ? .22 : .55})`; cx.lineWidth = 1.2 / Math.sqrt(V.z); cx.beginPath(); cx.moveTo(A.x, A.y); cx.lineTo(x, y); cx.stroke(); cx.lineWidth = 1; }
			for (const f of k.files || []) { const fp = S.rects.get(f)?.p; if (fp?.dx != null) { cx.strokeStyle = `rgba(169,207,142,${quiet ? .12 : .4})`; cx.setLineDash([1, 3]); cx.beginPath(); cx.moveTo(x, y); cx.lineTo(fp.dx, fp.dy); cx.stroke(); cx.setLineDash([]); } }
			cx.fillStyle = quiet ? 'rgba(169,207,142,.4)' : KCOL.command; cx.beginPath(); cx.arc(x, y, Math.max(.5, r), 0, 6.283); cx.fill();
			if (kc > .05 && !still) { cx.strokeStyle = `rgba(169,207,142,${.3 + .5 * kc})`; cx.beginPath(); cx.arc(x, y, r + 2.5 + Math.sin(t * .02 * (1 + 4 * kc)) * 1.2, 0, 6.283); cx.stroke(); }
			if (sg === M.hoverSat) { cx.strokeStyle = '#ebe8e3'; cx.beginPath(); cx.arc(x, y, r + 4, 0, 6.283); cx.stroke(); }
		}
		/* a progress bar is a ring round whatever is reporting it (Ben, 2026-11-18: "progress bars should be represented as a
		   ring around the respective process/subtask"): the busiest child process when there is one, else the running command's
		   own dot, else the agent; one ring per bar, further out for each. An unknown fraction is a turning quarter. */
		const bars = (A.a.progress || []).filter((b) => !b.done);
		if (bars.length) {
			const live = [...A.sat.values()].filter((q) => !q.gone && q.x != null && !(q.k.age > 60 && !q.k.cpu)).sort((x, y) => (/build-progress/.test(y.k.cmd) ? 1e6 : 0) + (y.k.cpu || 0) - (/build-progress/.test(x.k.cmd) ? 1e6 : 0) - (x.k.cpu || 0))[0];
			const run = A.a.calls.find((c) => c.open && c.kind === 'command' && !c.by), cp = run && M.callPos.get(run.id), at = live ? { x: live.x, y: live.y, r: live.r } : cp ? { x: cp.x, y: cp.y, r: 4 } : { x: A.x, y: A.y, r: 22 };
			bars.slice(0, 3).forEach((b, i) => {
				const rr = at.r + 4.5 + i * 4, zs2 = Math.sqrt(V.z);
				cx.lineWidth = 2.4 / zs2; cx.lineCap = 'round'; cx.strokeStyle = 'rgba(235,232,227,.16)'; cx.beginPath(); cx.arc(at.x, at.y, rr, 0, 6.283); cx.stroke();
				cx.strokeStyle = '#ebe8e3'; cx.beginPath(); if (b.frac == null) { const a0 = still ? 0 : t * .004; cx.arc(at.x, at.y, rr, a0, a0 + 1.57); } else cx.arc(at.x, at.y, rr, -1.5708, -1.5708 + Math.max(.02, b.frac) * 6.283); cx.stroke(); cx.lineWidth = 1; cx.lineCap = 'butt';
			});
			A.bars = { at, bars };
		} else A.bars = null;
		if (still || !A.awake) continue;
		// from the avatar itself: its whole CPU, in its colour, as before; the satellites' sparks above are in ADDITION to
		// these (Ben, 2026-11-18: "should be in addition to its main avatar particles")
		A.acc += dt * A.cpu * 52; while (A.acc >= 1) { A.acc--; spark(A, `hsl(${A.hue} 80% 72%)`, 22 + 95 * A.cpu * (.5 + Math.random()), .7 + Math.random() * .8); }
		const io = A.a.io ? A.a.io.read + A.a.io.write : 0; A.io += dt * rate(io, 9);
		while (A.io >= 1) { A.io--; M.parts.push({ x: A.x + (Math.random() - .5) * 18, y: A.y + 6, vx: (Math.random() - .5) * 8, vy: 26 + Math.random() * 30, life: 1.2, age: 0, color: '#d9cdb4', kind: 'bit' }); }
		if (A.a.conns?.length) { A.tx = 0; A.rx = 0; } else { A.tx += dt * rate(A.a.net?.tx || 0, 7); A.rx += dt * rate(A.a.net?.rx || 0, 7); } /* with named ends, the traffic rides the flows to them instead */
		while (A.tx >= 1) { A.tx--; M.parts.push({ x: A.x, y: A.y - 8, vx: (Math.random() - .5) * 50, vy: -(170 + Math.random() * 90), life: Math.max(.3, A.y / 220), age: 0, color: KCOL.web, kind: 'streak' }); }
		while (A.rx >= 1) { A.rx--; const sx = A.x + (Math.random() - .5) * 120, T = Math.max(.3, A.y / 220); M.parts.push({ x: sx, y: 0, vx: (A.x - sx) / T, vy: A.y / T, life: T, age: 0, color: '#9fd8ff', kind: 'streak' }); }
	}
	const keepP = [];
	for (const p of M.parts) {
		p.age += dt; if (p.age < 0) { keepP.push(p); continue; } if (p.age >= p.life) continue;
		p.x += p.vx * dt; p.y += p.vy * dt; if (!p.kind) { p.vx *= 1 - dt * 1.1; p.vy *= 1 - dt * 1.1; }
		const u = 1 - p.age / p.life; cx.globalAlpha = Math.min(1, u * 1.4);
		if (p.kind === 'bit') { cx.fillStyle = p.color; cx.fillRect(p.x - 1.3, p.y - 1.3, 2.6, 2.6); }
		else { const k = p.kind === 'streak' ? .07 : .045; cx.strokeStyle = p.color; cx.lineWidth = p.kind === 'streak' ? 1.5 : 1.2; cx.beginPath(); cx.moveTo(p.x, p.y); cx.lineTo(p.x - p.vx * k, p.y - p.vy * k); cx.stroke(); }
		keepP.push(p);
	}
	M.parts = keepP; cx.globalAlpha = 1; cx.lineWidth = 1;
	// pulses along the net
	const now = performance.now(), keepL = [];
	for (const pl of M.pulses) {
		const u = (now - pl.t0) / pl.dur; if (u < 0) { keepL.push(pl); continue; }
		if (u >= 1) { arrive(pl); continue; }
		const pts = [pl.from, ...pl.path.map((p) => ({ x: p.dx ?? p.tx, y: p.dy ?? p.ty }))], at = (v) => { const f = Math.max(0, Math.min(1, v)) * (pts.length - 1), i = Math.min(pts.length - 2, Math.floor(f)), r = f - i; return { x: pts[i].x + (pts[i + 1].x - pts[i].x) * r, y: pts[i].y + (pts[i + 1].y - pts[i].y) * r }; };
		cx.strokeStyle = pl.color; cx.lineWidth = 2.2; cx.lineCap = 'round'; cx.beginPath();
		for (let k = 0; k <= 8; k++) { const q = at(u - .16 + .02 * k); if (k) cx.lineTo(q.x, q.y); else cx.moveTo(q.x, q.y); }
		cx.globalAlpha = .75; cx.stroke(); cx.globalAlpha = 1;
		const hd = at(u); cx.fillStyle = pl.color; cx.globalAlpha = .22; cx.beginPath(); cx.arc(hd.x, hd.y, 7, 0, 6.283); cx.fill(); cx.globalAlpha = 1; cx.beginPath(); cx.arc(hd.x, hd.y, 3, 0, 6.283); cx.fill(); /* a soft disc, not shadowBlur: that is slow on large canvases */
		keepL.push(pl);
	}
	M.pulses = keepL; cx.lineWidth = 1;
	const keepR = [];
	for (const r of M.rings) {
		const u = (now - r.t0) / r.dur; if (u < 0) { keepR.push(r); continue; } if (u >= 1) continue;
		const e = 1 - (1 - u) ** 2; cx.globalAlpha = 1 - u; cx.strokeStyle = r.color; cx.lineWidth = r.width; cx.beginPath(); cx.arc(r.x, r.y, Math.max(.5, r.r0 + (r.r1 - r.r0) * e), 0, 6.283); cx.stroke(); keepR.push(r);
	}
	M.rings = keepR; cx.globalAlpha = 1; cx.lineWidth = 1;
}
RAF = requestAnimationFrame(frame);
/* Zoom and pan (Ben, 2026-11-18: "should allow for zooming in"): wheel or pinch zooms about the pointer, a drag on empty
   space pans, + and - step, 0 or a double click puts it back. The canvas redraws at the new scale (so it stays sharp); the
   characters' layer and the threads follow with one CSS transform. Hit tests go through the same view. */
const V = { z: 1, x: 0, y: 0 };
function setView(z, x, y) {
	z = Math.max(1, Math.min(8, z)); const w = M.w || 1, hh = M.h || 1;
	V.z = z; V.x = Math.min(0, Math.max(w - w * z, x)); V.y = Math.min(0, Math.max(hh - hh * z, y));
	const tf = `translate(${V.x}px,${V.y}px) scale(${V.z})`; for (const id of ['chars', 'trails', 'fx']) { $(id).style.transformOrigin = '0 0'; $(id).style.transform = tf; }
	$('zoomout').hidden = V.z === 1; $('zoomout').textContent = V.z.toFixed(1).replace('.0', '') + '× · reset';
}
function zoomAt(f, px, py) { const z = Math.max(1, Math.min(8, V.z * f)), k = z / V.z; setView(z, px - (px - V.x) * k, py - (py - V.y) * k); }
{
	const st = $('stage'), local = (e) => { const b = st.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
	st.addEventListener('wheel', (e) => { e.preventDefault(); const [x, y] = local(e); zoomAt(Math.exp(-e.deltaY * (e.ctrlKey ? .012 : .0018)), x, y); }, { passive: false });
	const pts = new Map(); let drag = null, pinch = 0;
	st.addEventListener('pointerdown', (e) => { pts.set(e.pointerId, e); if (pts.size === 1 && (e.target === cv)) drag = { x: e.clientX, y: e.clientY, vx: V.x, vy: V.y, moved: false }; if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY); drag = null; } });
	addEventListener('pointermove', (e) => {
		if (!pts.has(e.pointerId)) return; pts.set(e.pointerId, e);
		if (pts.size === 2 && pinch) { const [a, b] = [...pts.values()], dd = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), r = st.getBoundingClientRect(); zoomAt(dd / pinch, (a.clientX + b.clientX) / 2 - r.left, (a.clientY + b.clientY) / 2 - r.top); pinch = dd; S.panned = true; }
		else if (drag && V.z > 1) { const dx = e.clientX - drag.x, dy = e.clientY - drag.y; if (Math.abs(dx) + Math.abs(dy) > 4) { drag.moved = true; S.panned = true; } if (drag.moved) setView(V.z, drag.vx + dx, drag.vy + dy); }
	});
	const up = (e) => { pts.delete(e.pointerId); if (pts.size < 2) pinch = 0; if (!pts.size) { drag = null; setTimeout(() => { S.panned = false; }, 0); } };
	addEventListener('pointerup', up); addEventListener('pointercancel', up);
	st.addEventListener('dblclick', (e) => { if (e.target === cv) setView(1, 0, 0); });
	document.addEventListener('keydown', (e) => { if (e.ctrlKey || e.metaKey || e.altKey) return; if (e.key === '+' || e.key === '=') zoomAt(1.4, M.w / 2, M.h / 2); else if (e.key === '-') zoomAt(1 / 1.4, M.w / 2, M.h / 2); else if (e.key === '0') setView(1, 0, 0); });
	$('zoomout').addEventListener('click', () => setView(1, 0, 0));
}
/* Characters glide (Ben, 2026-11-18: "can we smooth movement of the agents a bit more?"): a new place used to arrive every
   two seconds and a one-second CSS transition chased it, so an agent moved in steps and paused. Now each character is eased
   towards its place every frame, slowly (about 1.6 s to cover most of the way) and only settling as it gets close, and its
   files are drawn towards theirs at the same pace, so a constellation travels as one. */
function glideChars(dt) {
	const k = 1 - Math.exp(-dt * 1.25);
	for (const [key, c] of S.chars) {
		if (!c._t || !c._p) continue;
		const dx = c._t.x - c._p.x, dy = c._t.y - c._p.y; if (Math.abs(dx) < .05 && Math.abs(dy) < .05) continue;
		c._p.x += dx * k; c._p.y += dy * k;
		c.style.transform = `translate3d(${c._p.x.toFixed(2)}px,${c._p.y.toFixed(2)}px,0)`;
		S.pos.set(key, { x: c._p.x, y: c._p.y - c._o.px * .5 });
	}
}
function hitEnd(e) {
	const b = cv.getBoundingClientRect(), x = (e.clientX - b.left - V.x) / V.z, y = (e.clientY - b.top - V.y) / V.z; let best = null, bd = (11 / Math.sqrt(V.z)) ** 2;
	for (const en of M.ends?.values() || []) { const dd = (en.x - x) ** 2 + (en.y - y) ** 2; if (dd < bd) { bd = dd; best = en; } }
	return best;
}
/* What the pointer is on, and everything joined to it (Ben, 2026-11-19: "add highlighting on mouseover so i can see the
   connections better"): over a file, the chats that touched it; over a chat (its character or its lane), every file it
   touched; over a folder node, its files and their chats. Their lines are drawn full and heavier, the rest sink to a
   tenth, other files and characters dim. Null when the pointer is on none of these. */
function hlSet() {
	const files = new Set(), agents = new Set();
	if (M.hover && M.files.get(M.hover.key) === M.hover) { files.add(M.hover); for (const o of M.hover.own) if (o.id !== HIST.id) agents.add(o.id); }
	else if (M.hoverAgent) { agents.add(M.hoverAgent); for (const p of M.all) if (p.own.some((o) => o.id === M.hoverAgent)) files.add(p); }
	else if (M.hoverDir) { const walk = (nd) => { for (const fp of nd.files) { files.add(fp); for (const o of fp.own) if (o.id !== HIST.id) agents.add(o.id); } nd.kids.forEach(walk); }; walk(M.hoverDir); }
	else return null;
	return files.size && agents.size ? { files, agents } : null; // an old file no chat on the map touched has nothing to light: nothing is dimmed for it
}
function hlChars() { // the characters follow: those not joined to what is hovered step back
	const HL = hlSet(), key = HL ? [...HL.agents].sort().join(',') + '|' + HL.files.size : '';
	if (key === M.hlKey) return; M.hlKey = key;
	for (const [k, c] of S.chars) c.classList.toggle('dim', Boolean(HL) && !HL.agents.has(k.split(':')[1]));
}
function hitNet(e) {
	const b = cv.getBoundingClientRect(), x = (e.clientX - b.left - V.x) / V.z, y = (e.clientY - b.top - V.y) / V.z; let best = null, bd = (5 / Math.sqrt(V.z)) ** 2;
	for (const nd of M.netDots || []) { const dd = (nd.x - x) ** 2 + (nd.y - y) ** 2; if (dd < bd) { bd = dd; best = nd; } }
	return best;
}
const isWeb = (u) => typeof u === 'string' && /^https?:\/\//i.test(u);
const showUrl = (u, n = 64) => clipT(String(u).replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''), n);
const fmtBytes = (b) => b >= 1e9 ? (b / 1e9).toFixed(1) + ' GB' : b >= 1e6 ? (b / 1e6).toFixed(1) + ' MB' : b >= 1e3 ? Math.round(b / 1e3) + ' kB' : Math.round(b) + ' B';
// the links behind a list of calls, newest first, one row a URL: [{url, what, at, a, err, errText}]
function linksOf(calls, max = 12) { const out = [], seen = new Set(); for (const q of calls) { if (!isWeb(q.nt.url) || seen.has(q.nt.url)) continue; seen.add(q.nt.url); out.push({ url: q.nt.url, what: q.nt.what, at: q.at, a: q.a, err: q.c.err, errText: q.c.errText }); if (out.length >= max) break; } return out; }
// a site's links: what the feed's calls reached, then the ledger's (all time), one row a URL, newest first
function siteLinks(en, max) { const out = linksOf(en.calls || [], max), seen = new Set(out.map((l) => l.url)); for (const l of en.all?.links || []) { if (out.length >= max) break; if (!isWeb(l.url) || seen.has(l.url)) continue; seen.add(l.url); out.push({ url: l.url, what: l.what + (l.n > 1 ? ` ×${l.n}` : ''), at: l.at, a: { title: l.chat || '' }, err: l.err }); } return out.sort((x, y) => (y.at || 0) - (x.at || 0)); }
const agentNet = (a, now) => a.calls.flatMap((c) => (c.net || []).map((nt) => ({ a, c, nt, at: c.at || now }))).sort((x, y) => y.at - x.at);
const linkRow = (l, now, who) => h('a', { class: 'row lk' + (l.err ? ' bad' : ''), href: l.url, target: '_blank', rel: 'noopener noreferrer', title: l.url }, h('span', { class: 'rl' }, showUrl(l.url, 46)), h('span', { class: 'ra' }, `${who ? clipT(l.a.title, 22) + ' · ' : ''}${clipT(l.what, 30)} · ${ago(l.at, now)}${l.err ? ' · failed' : ''}`));
function hitCall(e) {
	const b = cv.getBoundingClientRect(), x = (e.clientX - b.left - V.x) / V.z, y = (e.clientY - b.top - V.y) / V.z; let best = null, bd = (5 / Math.sqrt(V.z)) ** 2;
	for (const q of M.callDots || []) { const dd = (q.x - x) ** 2 + (q.y - y) ** 2; if (dd < bd) { bd = dd; best = q; } }
	return best;
}
function hitDir(e) {
	const b = cv.getBoundingClientRect(), x = (e.clientX - b.left - V.x) / V.z, y = (e.clientY - b.top - V.y) / V.z; let best = null, bd = (7 / Math.sqrt(V.z)) ** 2;
	for (const nd of M.tree || []) { if (nd.x == null || !(S.tree || nd.files.length)) continue; const dd = (nd.x - x) ** 2 + (nd.y - y) ** 2; if (dd < bd) { bd = dd; best = nd; } }
	return best;
}
function hitTool(e) {
	const b = cv.getBoundingClientRect(), x = (e.clientX - b.left - V.x) / V.z, y = (e.clientY - b.top - V.y) / V.z; let best = null, bd = 8 * 8;
	for (const list of M.tools?.values() || []) for (const tl of list) { if (tl.dx == null) continue; const dd = (tl.dx - x) ** 2 + (tl.dy - y) ** 2; if (dd < bd) { bd = dd; best = tl; } }
	return best;
}
function hitSat(e) {
	const b = cv.getBoundingClientRect(), x = (e.clientX - b.left - V.x) / V.z, y = (e.clientY - b.top - V.y) / V.z; let best = null, bd = 11 * 11;
	for (const A of M.agents.values()) for (const sg of A.sat?.values() || []) { if (sg.x == null || sg.gone) continue; const dd = (sg.x - x) ** 2 + (sg.y - y) ** 2; if (dd < bd) { bd = dd; best = sg; } }
	return best;
}
function hitPoint(e) {
	const b = cv.getBoundingClientRect(), x = (e.clientX - b.left - V.x) / V.z, y = (e.clientY - b.top - V.y) / V.z; let best = null, bd = 16 * 16;
	for (const p of M.files.values()) { const dd = ((p.dx ?? p.tx) - x) ** 2 + ((p.dy ?? p.ty) - y) ** 2; if (dd < bd) { bd = dd; best = p; } }
	return best;
}
window.vizDebug = () => ({ ends: [...(M.ends || new Map()).values()].map((e) => ({ name: e.name, kind: e.kind, lan: e.lan, x: e.x, y: e.y, users: e.users.length, flows: e.flows?.length || 0 })), beads: (M.beads || []).length, motion: !REDUCED.matches, captions: (S.data?.agents || []).filter((x) => x.caption?.now).length, hl: (() => { const q = hlSet(); return q ? { files: q.files.size, agents: [...q.agents], dim: document.querySelectorAll('.char.dim').length } : null; })(), history: { idx: S.histIdx, label: HIST_STEPS[S.histIdx][0], loaded: S.past ? S.past.files.length : 0, shown: M.histN || 0, fades: [...M.files.values()].filter((p) => p.hist).map((p) => p.histA), building: S.past?.building || null }, net: { dots: (M.netDots || []).map((q) => ({ x: q.x, y: q.y, site: q.e.name, url: q.q.nt.url || null, err: Boolean(q.q.c.err) })), sites: [...(M.ends || new Map()).values()].map((e) => ({ key: e.key, name: e.name, x: e.x, y: e.y, calls: e.calls?.length || 0, fails: e.fails?.length || 0, only: Boolean(e.only), fade: e.fadeA, all: e.all ? e.all.n : 0, links: siteLinks(e, 40).length, hist: e.hist?.s.length || 0, total: e.hist ? e.hist.rx + e.hist.tx : 0 })) }, hubCaps: (M.tree || []).filter((q) => q.files.length).map((q) => ({ key: q.key, caps: capsFor(q.files.map((fp) => fp.full), 'folders').map((c) => c.text), files: q.files.flatMap((fp) => capsFor([fp.full], 'files').map((c) => c.text)) })).filter((q) => q.caps.length || q.files.length), quality: { lvl: Q.lvl, ms: Q.ms, canvas: cv.width, slowDraws: L.n || 0, slowCanvas: cv0.width }, satScale: S.sats, hubs: (M.tree || []).filter((q) => q.hub).map((q) => ({ key: q.key, n: q.files.length, x: q.hub.x, y: q.hub.y, spread: q.hub.spread, far: Math.max(...q.files.map((p) => Math.hypot(p.ax - q.hub.x, p.ay - q.hub.y))), near: Math.min(...q.files.map((p) => Math.hypot(p.ax - q.hub.x, p.ay - q.hub.y))) })), fileR: Math.max(0, ...[...M.files.values()].map((p) => p.size * S.sats / 1.8)), satR: [...M.agents.values()].flatMap((A) => [...(A.sat?.values() || [])].map((q) => q.r)).filter((x) => x > 0), chars: [...S.chars].map(([key, c]) => ({ key, x: c._p?.x, y: c._p?.y, tx: c._t?.x, ty: c._t?.y })), marks: { mixed: [...M.files.values()].filter((p) => p.mix?.length > 1).length, fails: [...M.files.values()].filter((p) => p.fails).length, git: [...M.files.values()].filter((p) => p.git).length, contested: [...M.files.values()].filter((p) => p.rivals?.length > 1).length, bars: [...M.agents.values()].filter((A) => A.bars).length }, density: S.density, green: M.parts.filter((q) => q.color === KCOL.command && !q.kind).length, tree: (M.tree || []).map((q) => ({ key: q.key, files: q.files.length, kids: q.kids.length, parent: q.parent?.key || null, x: q.x })), calls: (M.callDots || []).map((q) => ({ kind: q.c.kind, tool: q.tl.tool, x: q.x, y: q.y })), view: { ...V }, types: [...new Set([...M.files.values()].map((p) => p.type))], tools: [...(M.tools || new Map()).values()].flat().map((q) => ({ tool: q.tool, provider: q.provider, kind: q.kind, x: q.dx, y: q.dy })), compass: (M.compass || []).map((g) => g.name), shared: [...M.files.values()].filter((p) => p.shared).length, slots: [...(M.slots || new Map()).values()].map((s) => ({ x: s.x, y: s.y, R: s.R, fade: s.fade })), sats: [...M.agents.values()].reduce((n, A) => n + (A.sat?.size || 0), 0), links: 0, moved: 0, files: M.files.size, lattice: 0, tris: 0, edges: 0, parts: M.parts.length, launched: M.launched, agents: M.agents.size, w: M.w, h: M.h,
	compass: (M.compass || []).map((g) => g.name + (g.web ? '@web' : g.far ? '@far' : '')), points: [...M.files.values()].map((p) => ({ full: p.full, type: p.type, dir: p.dir, x: p.dx ?? p.tx, y: p.dy ?? p.ty, heat: p.st.heat, open: Boolean(p.st.open) })) });

/* where each character stands: the file it is on now (an open call), else the last one it touched, else its folder */
function standOn(a, by) {
	const own = whose(a, by), mine = a.touches.filter((t) => !t.proc && own(t) && S.rects.has(t.path));
	const t = mine.find((x) => x.open) || mine.reduce((m, x) => !m || (x.at || 0) > (m.at || 0) ? x : m, null);
	return t ? t.path : null;
}
function drawChars(d) {
	const seen = new Set(), stage = $('stage').getBoundingClientRect(), taken = new Map(), box = $('chars');
	const put = (key, target, fallback, o) => {
		seen.add(key);
		let c = S.chars.get(key);
		const r = target && S.rects.get(target);
		let x, y;
		if (r) { const n = taken.get(target) || 0; taken.set(target, n + 1); x = r.x + (n ? ((n % 2 ? 1 : -1) * Math.ceil(n / 2) * o.px * 1.7) : 0); y = r.y + (r.dir ? 0 : Math.min(4, r.h / 5)); }
		else ({ x, y } = fallback);
		x = Math.max(o.px * .6, Math.min(stage.width - o.px * .6, x)); y = Math.max(o.px * .9 + 16, Math.min(stage.height - 14, y));
		if (!c) {
			c = h('div', { class: 'char' + (o.sub ? ' sub' : '') }, h('div', { class: 'in' }, h('div', { class: 'rig' }, h('span', { class: 'bub', hidden: true }), o.body), h('span', { class: 'ctx', hidden: true }, h('b')), h('span', { class: 'nm' }), h('span', { class: 'pips' })));
			c.style.transform = `translate(${x}px,${y}px)`; c.style.setProperty('--c', o.color);
			const sd = identHash(key); c.style.setProperty('--sp', (.82 + (sd % 100) / 250).toFixed(2)); c.style.setProperty('--ph', (-(sd % 1700) / 1000).toFixed(2) + 's');
			S.chars.set(key, c); box.append(c);
		}
		c._o = o; c.firstChild._key = key;
		c._t = { x, y }; if (!c._p || REDUCED.matches) { c._p = { x, y }; c.style.transform = `translate(${x}px,${y}px)`; } /* from here the frame loop glides it (glideChars) */
		if (!o.sub) { const sd = identHash(key); c.style.setProperty('--sp', ((.82 + (sd % 100) / 250) * (1.5 - 1.05 * cpuFrac(o.a.cpu))).toFixed(2)); } // one axis each: CPU is tempo, RAM is size
		{ const cb = c.querySelector('.ctx'), pc = o.sub ? null : o.a.context; if (cb) { cb.hidden = pc == null; if (pc != null) { cb.firstChild.style.width = Math.max(4, Math.min(100, pc)) + '%'; cb.className = 'ctx' + (pc >= 90 ? ' bad' : pc >= 75 ? ' warn' : ''); cb.title = pc + '% of its context used'; } } }
		c.style.opacity = o.fade == null ? '' : (.22 + .78 * o.fade).toFixed(2); c.style.zIndex = o.sub ? 1 : o.asleep ? 1 : 3;
		c.className = 'char' + (o.sub ? ' sub' : '') + (o.working ? ' working' : '') + (o.asleep ? ' asleep' : '') + (o.waiting ? ' waiting' : '') + (S.sel === key ? ' sel' : '');
		const bub = c.querySelector('.bub'), sig = o.bubble || '';
		if (bub._sig !== sig) { bub._sig = sig; bub.hidden = !sig; bub.replaceChildren(); if (sig === 'think') bub.append(h('span', { class: 'dots' }, h('s'), h('s'), h('s'))); else if (sig === 'zz') bub.append('z'); else if (sig === 'ask') bub.append('?'); else if (sig) bub.append(glyph(sig, 10)); }
		S.pos.set(key, { x: c._p.x, y: c._p.y - o.px * .5 });
		return c;
	};
	d.agents.forEach((a, i) => {
		const hue = hueOf(a.id, a.mark), key = 'a:' + a.id, fade = fadeOf(a, d.now), px = 2 * Math.round((30 + 14 * ramFrac(a.ram)) * (.62 + .38 * fade) / 2);
		const openCall = a.awake && a.calls.filter(whose(a, null)).find((c) => c.open);
		const waiting = a.state === 'requires_action';
		let c = S.chars.get(key);
		const live = liveOf(a, null, d.now);
		const o = { a, px, live, color: colorOf(hue), working: a.working && !waiting, asleep: !a.awake, waiting, fade, bubble: waiting ? 'ask' : !a.awake ? '' : openCall ? openCall.kind : a.working ? 'think' : '' };
		o.sig = px + JSON.stringify(a.mark) + live.sig;
		if (!c) o.body = body(a.id, a.mark, hue, px, live); else if (c._o.sig !== o.sig) redraw(c, body(a.id, a.mark, hue, px, live));
		const sl = M.slots.get(a.id);
		c = put(key, null, { x: sl.x, y: sl.y + px * .5 }, o);
		label(c, clipT(a.title, 22), planOf(a, null));
		const p = S.pos.get(key);
		a.subagents.forEach((s, j) => {
			const sk = 's:' + a.id + ':' + s.id, ang = -Math.PI / 2 + (j + 1) * 1.1, sub = S.chars.get(sk);
			const sl = liveOf(a, s.id, d.now), so = { a, sub: s, px: 17, live: sl, sig: sl.sig, color: colorOf(hue, 76), working: true, bubble: '' };
			if (!sub) so.body = body(s.id, null, hue, 17, sl); else if (sub._o.sig !== so.sig) redraw(sub, body(s.id, null, hue, 17, sl));
			label(put(sk, standOn(a, s.id), { x: p.x + Math.cos(ang) * (px + 22), y: p.y + px * .5 + Math.sin(ang) * (px * .9) + 26 }, so), clipT(s.desc, 16), planOf(a, s.id));
		});
	});
	for (const [key, el] of S.chars) if (!seen.has(key)) { el.remove(); S.chars.delete(key); S.pos.delete(key); }
}
function label(c, text, plan) {
	const nm = c.querySelector('.nm'), pp = c.querySelector('.pips'), sig = plan.map((t) => t.status[0]).join('');
	if (nm.textContent !== text) nm.textContent = text;
	if (pp._sig !== sig) { pp._sig = sig; const done = plan.filter((t) => t.status === 'completed').length; pp.replaceChildren(...(plan.length ? [h('i', { class: 'pring', style: `--f:${(done / plan.length).toFixed(3)}`, title: `${done} of ${plan.length} subtasks done` })] : []), ...pipsOf(plan, 10)); pp.hidden = !plan.length; }
}
// a new drawing into the standing wrapper: the wrapper keeps its place in its movement, only the class says what it does now
function redraw(c, fresh) { const w = c.querySelector('.body'); w.className = fresh.className; w.replaceChildren(fresh.firstChild); }
/* faint threads from each agent to the last few files it touched */
function drawTrails(d, now) {
	const g = $('trails'); g.replaceChildren();
	for (const a of d.agents) {
		const p = S.pos.get('a:' + a.id); if (!p) continue;
		const hue = hueOf(a.id, a.mark), done = new Set(), all = S.sel === 'a:' + a.id;
		for (const sub of a.subagents) { const q = S.pos.get(`s:${a.id}:${sub.id}`); if (q) g.append(svg('path', { d: `M${p.x} ${p.y}Q${(p.x + q.x) / 2} ${Math.max(p.y, q.y) + 14} ${q.x} ${q.y}`, fill: 'none', stroke: colorOf(hue, 76), 'stroke-width': 1.4, opacity: .7, 'stroke-linecap': 'round', class: 'tether' })); }
		for (const t of a.touches) {
			break; // the spokes on the canvas are the threads now
			if (done.has(t.path) || !t.at) continue; const r = S.rects.get(t.path); if (!r) continue; done.add(t.path);
			const age = now - t.at, op = all ? .5 : .34 * Math.exp(-age / 180_000); if (op < .03) continue;
			const mx = (p.x + r.x) / 2, my = (p.y + r.y) / 2 - Math.min(40, Math.hypot(p.x - r.x, p.y - r.y) * .18);
			g.append(svg('path', { d: `M${p.x} ${p.y}Q${mx} ${my} ${r.x} ${r.y}`, fill: 'none', stroke: colorOf(hue), 'stroke-width': t.open ? 1.6 : 1, 'stroke-dasharray': t.open ? null : '2 4', opacity: t.open ? .8 : op.toFixed(2), 'stroke-linecap': 'round' }));
		}
	}
}
function miniIdent(a, px = 16) { const s = body(a.id, a.mark, hueOf(a.id, a.mark), px, null).firstChild; s.setAttribute('viewBox', '-1 -1 22 22'); s.setAttribute('width', px); s.setAttribute('height', px); s.setAttribute('class', 'gl'); return s; }
function sparkline(vals, w, hgt, color) {
	const mx = Math.max(1, ...vals), n = vals.length, pts = vals.map((v, i) => `${(w * i / Math.max(1, n - 1)).toFixed(1)},${(hgt - 1 - (hgt - 2) * v / mx).toFixed(1)}`).join(' ');
	return svg('svg', { width: w, height: hgt, class: 'spark-l' }, svg('polyline', { points: pts, fill: 'none', stroke: color, 'stroke-width': 1.2, 'stroke-linejoin': 'round' }));
}
const pipsOf = (plan, max = 14) => { const p = plan.slice(0, max).map((t) => h('i', { class: 'pip ' + t.status })); if (plan.length > max) p.push(h('i', { class: 'pipmore' }, '+' + (plan.length - max))); return p; };
const planOf = (a, by) => a.plan.filter((t) => (t.by || null) === by);
function drawLanes(d) {
	const box = $('lanes'), seen = new Set();
	if (!d.agents.some((a) => a.awake || a.calls.some((c) => c.at && d.now - c.at < WINDOW_MS))) { box.replaceChildren(); S.lanes.clear(); return; }
	if (!box.querySelector('.axis')) box.prepend(h('div', { class: 'axis' }, h('span', {}, '10 min ago'), h('span', {}, '5 min'), h('span', {}, 'now')));
	const rows = [];
	for (const a of d.agents) {
		if (!a.awake && !a.calls.some((c) => c.at && d.now - c.at < WINDOW_MS)) continue; // an idle chat has no lane; it is still on the mesh, fading
		const running = new Set(a.subagents.map((x) => x.id));
		rows.push({ key: 'a:' + a.id, a, sub: null, calls: a.calls.filter((c) => !c.by || !running.has(c.by)) });
		for (const sub of a.subagents) rows.push({ key: `s:${a.id}:${sub.id}`, a, sub, calls: a.calls.filter((c) => c.by === sub.id) });
	}
	rows.forEach((r, i) => {
		const { a, sub, key } = r; seen.add(key);
		let L = S.lanes.get(key);
		if (!L) { L = { el: h('div', { class: 'lane' }, h('div', { class: 'who' }), h('div', { class: 'track' }), h('div', { class: 'res' })), evs: new Map() }; L.el._key = key; S.lanes.set(key, L); }
		if (box.children[i + 1] !== L.el) box.insertBefore(L.el, box.children[i + 1] || null);
		L.el.className = 'lane' + (sub ? ' sublane' : '') + (S.sel === key ? ' sel' : '');
		const plan = planOf(a, sub ? sub.id : null), color = colorOf(hueOf(a.id, a.mark), sub ? 76 : 66);
		const who = L.el.children[0], sig = (sub ? sub.desc : a.title) + JSON.stringify(a.mark) + plan.map((t) => t.status[0]).join('');
		if (who._sig !== sig) { who._sig = sig; who.replaceChildren(...[sub ? h('span', { class: 'elbow' }, '└') : miniIdent(a), sub ? glyph('agent', 9) : null, h('span', { class: 'wn', style: 'color:' + color }, sub ? sub.desc : a.title), plan.length ? h('span', { class: 'pips' }, pipsOf(plan, 8)) : null].filter(Boolean)); }
		const track = L.el.children[1], live = new Set();
		for (const c of r.calls) {
			if (!c.at || d.now - c.at > WINDOW_MS) continue;
			live.add(c.id);
			let ev = L.evs.get(c.id);
			const left = (100 * (1 - (d.now - c.at) / WINDOW_MS)).toFixed(2) + '%';
			if (!ev) { ev = h('span', { class: 'ev', style: `left:${left}` }); L.evs.set(c.id, ev); track.append(ev); }
			ev._call = c; ev._agent = a;
			ev.className = 'ev k-' + c.kind + ' h-' + (c.kind === 'edit' || c.kind === 'write' ? 3 : c.kind === 'command' || c.kind === 'agent' ? 2 : c.kind === 'read' || c.kind === 'search' || c.kind === 'web' ? 1 : 0) + (c.err ? ' err' : '') + (c.by && !sub ? ' sub' : '') + (c.open && a.awake ? ' open' : '');
			ev.style.left = `calc(${left} - 4px)`;
		}
		for (const [id, ev] of L.evs) if (!live.has(id)) { ev.remove(); L.evs.delete(id); }
		const res = L.el.children[2];
		if (sub) res.replaceChildren(h('span', {}, sub.toolUses != null ? sub.toolUses + ' calls' : r.calls.length + ' calls'), h('span', { class: 'rr' }, sub.background ? 'background' : ''));
		else { const hist = S.hist.get(a.id) || []; res.replaceChildren(sparkline(hist.map((x) => x.cpu || 0), 34, 14, '#f2c94c'), h('span', {}, h('b', {}, fmtCpu(a.cpu))), h('span', { class: 'rr' }, h('b', {}, fmtRam(a.ram)))); }
	});
	for (const [key, L] of S.lanes) if (!seen.has(key)) { L.el.remove(); S.lanes.delete(key); }
}
function drawTop(d) {
	const work = d.agents.filter((a) => a.working).length, subs = d.agents.reduce((n, a) => n + a.subagents.length, 0), wait = d.agents.filter((a) => a.state === 'requires_action').length;
	const files = new Set(); for (const a of d.agents) for (const t of a.touches) files.add(t.path);
	const contested = [...M.files.values()].filter((p) => p.rivals?.length > 1).length;
	const sum = $('sum'); sum.className = 'sum';
	const awake = d.agents.filter((a) => a.awake).length, idle = d.agents.length - awake, far = [...files].filter((f) => f[0] === '@').length;
	sum.textContent = d.agents.length ? `${awake} awake${idle ? ` · ${idle} recent` : ''} · ${work} working${subs ? ` · ${subs} subagent${subs > 1 ? 's' : ''}` : ''}${wait ? ` · ${wait} waiting for you` : ''} · ${files.size - far} files${far ? ` · ${far} elsewhere` : ''}${contested ? ` · ${contested} changed by two agents` : ''}${M.ends?.size ? ` · ${M.ends.size} far end${M.ends.size > 1 ? 's' : ''}` : ''}${S.histIdx >= 2 && S.past ? ` · ${M.histN || 0} of ${S.past.all} files from ${S.past.chats} chats, ${HIST_STEPS[S.histIdx][0]}${S.past.building?.left ? ' (still reading ' + S.past.building.left + ')' : ''}` : S.histIdx === 0 ? ' · last hour' : ''}${DEMO ? ' · demo data' : ''}` : (DEMO ? 'demo data' : '');
	const host = $('host');
	if (d.host) {
		const m = (label, pct, text) => h('span', { class: 'meter' + (pct >= 90 ? ' bad' : pct >= 75 ? ' warn' : ''), title: text }, label, h('i', {}, h('b', { style: `width:${Math.min(100, pct)}%` })), Math.round(pct) + '%');
		const mine = d.agents.reduce((n, a) => n + (a.ram || 0), 0);
		host.replaceChildren(m('cpu', d.host.cpu, 'host CPU'), m('ram', d.host.ram.percent, `host RAM; agents hold ${fmtRam(mine)}`));
	} else host.replaceChildren();
}
function legend() {
	const L = $('legend');
	for (const k of KINDS.slice(0, 8)) L.append(h('span', {}, glyph(k, 10), KIND_WORD[k]));
	const sh = (type, word) => { const c = h('canvas', { width: 24, height: 24, class: 'lg-shape' }), g = c.getContext('2d'); g.scale(2, 2); shape(g, type, 6, 6, 3.6); if (type === 'folder' || PLACE_COL[type]) { g.strokeStyle = PLACE_COL[type] || '#9c968c'; g.lineWidth = 1.2; g.stroke(); } else { g.fillStyle = '#9c968c'; g.fill(); } return h('span', {}, c, word); };
	L.append(h('span', { class: 'sep0' }), sh('code', 'code'), sh('doc', 'document'), sh('data', 'data'), sh('media', 'media'), sh('folder', 'folder'), sh('web', 'web place'), sh('away', 'another machine or service'), h('span', {}, 'fill and line = last action'), h('span', {}, 'solid line = changed, dashed = looked at'));
	L.append(h('span', { class: 'sep0' }), h('span', {}, 'slices of a file = changes / looks / commands'), h('span', {}, 'red dot = a failed call'), h('span', {}, 'small square at its foot = git (amber changed, hollow untracked)'), h('span', {}, 'coral glow = two agents changed it'), h('span', {}, 'bigger call dot = slower call'), h('span', {}, 'heavier line = bigger edit'), h('span', {}, 'wedge behind an agent = this turn, once round in 10 min'), h('span', {}, 'white ring = a progress bar'), h('span', {}, 'bar under an agent = context used'));
	L.append(h('span', { class: 'sep' }), h('span', {}, 'small dots by the agent = its calls, clustered by tool and provider, fading'), h('span', {}, 'scroll or pinch = zoom'), h('span', {}, 'agent: direction = where in the filesystem, distance from the middle = time since it last worked'), h('span', {}, 'file: closer to its agent = more recent'), h('span', {}, 'grey squares and lines = the folder tree'), h('span', {}, 'white ring = shared by two agents'), h('span', {}, 'size = RAM'), h('span', {}, 'speed and sparks = CPU (', glyph('command', 8), ' from the process that burns it)'), h('span', {}, glyph('command', 8), ' satellites = its processes'), h('span', {}, 'falling squares = disk'), h('span', {}, 'top band = what they are connected to (hexagon internet, square local); beads on the lines = bytes out (violet) and in (blue)'));
}

/* ----- hover and click ----- */
function showTip(e, kids) { const t = $('tip'); t.replaceChildren(...kids); t.hidden = false; const w = t.offsetWidth, hh = t.offsetHeight; t.style.left = Math.max(6, Math.min(innerWidth - w - 6, e.clientX + 14)) + 'px'; t.style.top = (e.clientY + hh + 22 > innerHeight ? e.clientY - hh - 12 : e.clientY + 16) + 'px'; }
function stateWord(a) { return a.state === 'requires_action' ? 'waiting for you' : a.working ? (a.activity === 'compacting' ? 'compacting' : 'working') : a.awake ? 'idle' : 'asleep'; }
function planLine(plan) {
	if (!plan.length) return null;
	const done = plan.filter((t) => t.status === 'completed').length, cur = plan.find((t) => t.status === 'in_progress');
	return h('div', { class: 'tr' }, h('span', { class: 'pips' }, pipsOf(plan, 12)), `${done}/${plan.length}${cur ? ' · ' + clipT(cur.text, 60) : ''}`);
}
/* Captions (Ben, 2026-11-19: "Let Haiku help caption areas of the agent viewer, so the tooltips show useful, human-readable
   activity"): the feed carries `a.caption` = { now, folders: {dir: line}, files: {path: line} } once the server's small
   model has read that chat's activity (lib/vizcap.mjs). Tooltips and the panel lead with those lines. */
const capDir = (p) => (p[0] === '@' ? p.slice(0, Math.max(p.indexOf(':') + 1, p.lastIndexOf('/'))) : p.slice(0, p.lastIndexOf('/')) || '/');
const capLine = (text, who, stale) => h('div', { class: 'tcap' + (stale ? ' stale' : '') }, who ? h('b', {}, who + ': ') : null, text, stale ? h('i', {}, ' · a moment ago') : null); // stale: the chat has done more since this was written
function capsFor(paths, kind, max = 3) { // the captions the chats gave these files (kind 'files') or their folders ('folders'): [{who, text}]
	const out = [], seen = new Set();
	for (const a of S.data?.agents || []) { const c = a.caption?.[kind]; if (!c) continue; for (const p of paths) { const t = c[kind === 'files' ? p : capDir(p)]; if (t && !seen.has(a.id + t)) { seen.add(a.id + t); out.push({ who: a.title, text: t, at: a.lastAt || 0 }); break; } } }
	return out.sort((x, y) => y.at - x.at).slice(0, max);
}
function tipFor(el, e) {
	M.hoverAgent = null;
	if (el === cv) {
		const en = e ? hitEnd(e) : null; M.hoverEnd = en;
		const nq = e ? hitNet(e) : null; M.hoverNet = nq ? nq.q : null;
		if (nq) { const q = nq.q, c = q.c; M.hover = null; M.hoverSat = null; M.hoverTool = null; M.hoverCall = null; M.hoverEnd = null; cv.style.cursor = isWeb(q.nt.url) ? 'pointer' : 'default';
			return [h('div', { class: 't1' }, glyph(c.kind, 11), `${nq.e.name} · ${q.nt.what}`), isWeb(q.nt.url) ? h('div', { class: 't2' }, showUrl(q.nt.url, 120)) : null, h('div', { class: 'tr' }, `${q.a.title} · ${c.tool === 'Bash' ? 'command' : c.tool.startsWith('mcp__') ? c.tool.split('__')[1] : c.tool} · ${c.open && q.a.awake ? 'running' : ago(q.at, S.data.now)}${c.dur ? ' · took ' + fmtDur(c.dur) : ''}`), c.err ? h('div', { class: 'tr c-bad' }, 'failed' + (c.errText ? ': ' + clipT(c.errText, 120) : '')) : null, isWeb(q.nt.url) ? h('div', { class: 'tr' }, 'click to open the link') : null]; }
		if (en) { M.hover = null; M.hoverSat = null; M.hoverTool = null; M.hoverCall = null; cv.style.cursor = 'pointer'; const how = { dns: 'a site a chat asked for resolves here', known: 'known address range', ptr: 'from its reverse name', ip: 'no name found', call: 'named by a call' }[en.kind], links = siteLinks(en, 4), hs = en.hist; return [h('div', { class: 't1' }, glyph('web', 11), en.name), h('div', { class: 't2' }, en.ips.size ? `${[...en.ips].slice(0, 3).join(', ')}${en.ips.size > 3 ? ' +' + (en.ips.size - 3) : ''} · port ${[...en.ports].slice(0, 3).join(', ')} · ${en.lan ? 'local network' : 'internet'} · ${how}` : `${en.lan ? 'another machine' : 'internet'} · no connection open now · ${how}`), en.n ? h('div', { class: 'tr' }, `${en.n} connection${en.n > 1 ? 's' : ''} · ↓ ${fmtRate(en.rx)} · ↑ ${fmtRate(en.tx)}`) : null, hs && (hs.rx + hs.tx > 0 || hs.s.some(Boolean)) ? h('div', { class: 'tr' }, sparkline(hs.s, 90, 16, '#c4a7f5'), `↓ ${fmtBytes(hs.rx)} ↑ ${fmtBytes(hs.tx)} since ${ago(hs.since, S.data.now).replace(' ago', '')} ago`) : null, en.all ? h('div', { class: 'tr' }, `${en.all.n} call${en.all.n > 1 ? 's' : ''} all time${en.all.fails ? ` · ${en.all.fails} failed` : ''} · last ${ago(en.all.last, S.data.now)} · first ${ago(en.all.first, S.data.now)}`) : en.calls?.length ? h('div', { class: 'tr' }, `${en.calls.length} recent call${en.calls.length > 1 ? 's' : ''}${en.fails.length ? ` · ${en.fails.length} failed` : ''}`) : null, en.fails?.[0]?.c.errText ? h('div', { class: 'tr c-bad' }, clipT(en.fails[0].c.errText, 110)) : null, ...en.users.filter((u) => u.n).slice(0, 4).map((u) => h('div', { class: 'tr' }, `${u.a.title} · ${u.n} · ↓ ${fmtRate(u.rx)} ↑ ${fmtRate(u.tx)}`)), ...links.map((l) => h('div', { class: 'tr' }, '↗ ' + showUrl(l.url, 70))), h('div', { class: 'tr' }, links.length ? 'click for the links' : 'click for details')]; }
		const cd = e ? hitCall(e) : null; M.hoverCall = cd;
		if (cd) { const c = cd.c, a = cd.tl.own.a; M.hover = null; M.hoverSat = null; M.hoverTool = null; cv.style.cursor = 'pointer'; return [h('div', { class: 't1' }, glyph(c.kind, 11), `${KIND_WORD[c.kind]} · ${cd.tl.name}`), c.label ? h('div', { class: 't2' }, c.label) : null, h('div', { class: 'tr' }, `${a.title} · from ${cd.tl.provider} · ${c.open && a.awake ? 'running for ' + fmtDur(S.data.now - c.at) : ago(c.at, S.data.now) + (c.dur != null ? ' · took ' + fmtDur(c.dur) : '')}${c.err ? ' · failed' : ''}`)]; }
		const tl = e ? hitTool(e) : null; M.hoverTool = tl;
		if (tl) { M.hover = null; M.hoverSat = null; cv.style.cursor = 'pointer'; return [h('div', { class: 't1' }, glyph(tl.kind, 11), tl.name), h('div', { class: 't2' }, tl.provider === 'Shell' ? `shell commands of this kind` : tl.provider === 'Remote machines' ? `commands run on this machine (ssh, scp, rsync, vstun)` : `${KIND_WORD[tl.kind]} tool · from ${tl.provider}`), h('div', { class: 'tr' }, `${tl.own.a.title} · ${tl.n} recent call${tl.n > 1 ? 's' : ''} · ${tl.open ? 'running now' : 'last ' + ago(tl.last, S.data.now)}`)]; }
		const sg = e ? hitSat(e) : null; M.hoverSat = sg;
		if (sg) { const k = sg.k; M.hover = null; cv.style.cursor = 'pointer'; return [h('div', { class: 't1' }, glyph('command', 11), k.name), h('div', { class: 't2' }, k.cmd), h('div', { class: 'tr' }, `process of ${sg.A.a.title} · cpu ${fmtCpu(k.cpu)} · ram ${fmtRam(k.rss)} · running ${k.age < 90 ? k.age + 's' : Math.round(k.age / 60) + 'm'}${k.net ? ` · net ↓ ${fmtRate(k.net.rx)} ↑ ${fmtRate(k.net.tx)}` : ''}`), ...(k.files || []).slice(0, 5).map((f) => h('div', { class: 'tr' }, 'open: ' + f))]; }
		const hp = e ? hitPoint(e) : null; M.hover = hp; cv.style.cursor = hp ? 'pointer' : '';
		const nd = !hp && e ? hitDir(e) : null; M.hoverDir = nd;
		if (nd) { const all = (q) => q.files.length + q.kids.reduce((s, k) => s + all(k), 0), who = new Set(); const walk = (q) => { for (const fp of q.files) for (const o of fp.own) who.add(S.data.agents.find((a) => a.id === o.id)?.title); q.kids.forEach(walk); }; walk(nd); const caps = capsFor(nd.files.map((fp) => fp.full), 'folders'); return [h('div', { class: 't1' }, nd.name + '/'), ...caps.map((c) => capLine(c.text, caps.length > 1 || who.size > 1 ? c.who : null)), h('div', { class: 't2' }, nd.sg.join('/')), h('div', { class: 'tr' }, `folder · ${all(nd)} file${all(nd) > 1 ? 's' : ''} shown${nd.kids.length ? ` · ${nd.kids.length} sub-folder${nd.kids.length > 1 ? 's' : ''}` : ''}`), [...who].filter(Boolean).length ? h('div', { class: 'tr' }, 'worked in by ' + [...who].filter(Boolean).slice(0, 4).join(', ')) : h('div', { class: 'tr' }, 'from earlier chats')]; }
	} else { M.hover = null; M.hoverSat = null; M.hoverTool = null; M.hoverCall = null; M.hoverDir = null; M.hoverEnd = null; }
	const d = S.data, now = d.now;
	const ch = el.closest('.char .in');
	if (ch) {
		const o = ch.parentNode._o, a = o.a; M.hoverAgent = a.id; M.hover = null; M.hoverDir = null;
		if (o.sub) return [h('div', { class: 't1' }, glyph('agent', 11), o.sub.desc), h('div', { class: 't2' }, `subagent of ${a.title}${o.sub.agent ? ' · ' + o.sub.agent : ''}${o.sub.background ? ' · background' : ''} · ${ACT_WORD[o.live.act] || ''}`), planLine(planOf(a, o.sub.id)), o.sub.said ? h('div', { class: 'tq' }, o.sub.said) : o.sub.prompt ? h('div', { class: 'tq' }, clipT(o.sub.prompt, 220)) : null];
		const open = a.calls.find((c) => c.open && !c.by && a.awake);
		return [h('div', { class: 't1' }, a.title), a.caption?.now ? capLine(a.caption.now, null, a.caption.stale) : null, h('div', { class: 't2' }, `${stateWord(a)}${a.working && a.since ? ' for ' + fmtDur(d.now - a.since) : ''}${a.context != null ? ' · context ' + a.context + '%' : ''}`), h('div', { class: 't2' }, `${a.working && ACT_WORD[o.live.act] && o.live.act !== 'ask' ? ACT_WORD[o.live.act] + ' · ' : ''}cpu ${fmtCpu(a.cpu)}${a.cpuTools ? ` (tools ${fmtCpu(a.cpuTools)})` : ''} · ram ${fmtRam(a.ram)}${a.io ? ` · disk ${fmtRate(a.io.read + a.io.write)}` : ''}${a.net ? ` · net ↓${fmtRate(a.net.rx)} ↑${fmtRate(a.net.tx)}` : ''}`), open ? h('div', { class: 'tr' }, glyph(open.kind, 10), `${open.tool}: ${open.label}`) : null, planLine(planOf(a, null)), a.thinking ? h('div', { class: 'tq' }, clipT(a.thinking.text, 260)) : a.said ? h('div', { class: 'tq' }, clipT(a.said.text, 220)) : null];
	}
	const ev = el.closest('.ev');
	if (ev) { const c = ev._call, a = ev._agent, sub = c.by && a.subagents.find((s) => s.id === c.by); return [h('div', { class: 't1' }, glyph(c.kind, 11), `${KIND_WORD[c.kind]} · ${c.tool}`), c.label ? h('div', { class: 't2' }, c.label) : null, h('div', { class: 'tr' }, `${a.title}${c.by ? ' › ' + (sub?.desc || 'subagent') : ''} · ${c.open && a.awake ? 'running' : ago(c.at, now)}${c.err ? ' · failed' : ''}`)]; }
	const lane = el.closest('.lane');
	if (lane) { M.hoverAgent = lane._key.split(':')[1] || null; M.hover = null; M.hoverDir = null; const [k, id, sid] = lane._key.split(':'), a = d.agents.find((x) => x.id === id), sub = k === 's' && a?.subagents.find((x) => x.id === sid); return !a ? null : sub ? [h('div', { class: 't1' }, glyph('agent', 11), sub.desc), h('div', { class: 't2' }, `subagent of ${a.title}${sub.agent ? ' · ' + sub.agent : ''}`), planLine(planOf(a, sub.id))] : [h('div', { class: 't1' }, a.title), a.caption?.now ? capLine(a.caption.now, null, a.caption.stale) : null, h('div', { class: 't2' }, `${stateWord(a)} · ${a.calls.length} recent calls`), planLine(planOf(a, null))]; }
	if (el === cv && M.hover) {
		const n = M.hover.n;
		const by = new Map(); for (const t of n.touches) { const k = t.agent.id + opKind(t.op); const x = by.get(k); if (!x) by.set(k, { ...t, n: 1 }); else { x.n++; if ((t.at || 0) > (x.at || 0)) x.at = t.at; x.open ||= t.open; } }
		const hfa = M.hover.histAll, histLines = hfa ? [h('div', { class: 'tr' }, `all time: ${hfa.n} call${hfa.n > 1 ? 's' : ''}${hfa.e ? ` · ${hfa.e} change${hfa.e > 1 ? 's' : ''}${hfa.lines ? ' (' + hfa.lines + ' lines)' : ''}` : ''} · ${hfa.nchats} chat${hfa.nchats > 1 ? 's' : ''} · first ${ago(hfa.first, now)} · last ${ago(hfa.last, now)}`), ...(M.hover.hist ? hfa.chats.slice(0, 4).map((c0) => h('div', { class: 'tr' }, `${clipT(c0.title || c0.id.slice(0, 8), 44)} · ${c0.n} · ${ago(c0.last, now)}`)) : [])] : [];
		const fcaps = capsFor([M.hover.full], 'files'), caps = fcaps.length ? fcaps : capsFor([M.hover.full], 'folders', 1).map((c) => ({ ...c, text: c.text, folder: true }));
		return [h('div', { class: 't1' }, n.name), ...caps.map((c) => capLine(c.text, M.hover.own.length > 1 || c.folder ? (c.folder ? 'folder' : c.who) : null)), h('div', { class: 't2' }, n.full || n.key), h('div', { class: 'tr' }, `${TYPE_WORD[M.hover.type] || 'file'} · last: ${KIND_WORD[M.hover.st.kind] || M.hover.st.kind}${M.hover.git ? ' · git: ' + GIT_WORD[M.hover.git] : ''}${M.hover.fails ? ` · ${M.hover.fails} failed call${M.hover.fails > 1 ? 's' : ''}` : ''}`), M.hover.rivals.length > 1 ? h('div', { class: 'tr c-bad' }, 'changed by both ' + M.hover.rivals.slice(0, 3).join(' and ') + ' in the last 15 minutes') : null, (() => { const was = [...new Set(n.touches.filter((t) => t.was).map((t) => t.was.slice(t.was.lastIndexOf('/') + 1)))]; return was.length ? h('div', { class: 'tr' }, `also from files since removed: ${was.slice(0, 4).join(', ')}${was.length > 4 ? ' and ' + (was.length - 4) + ' more' : ''}`) : null; })(), ...histLines, ...[...by.values()].filter((t) => t.agent !== HIST).slice(0, 6).map((t) => h('div', { class: 'tr' }, glyph(opKind(t.op), 10), `${t.agent.title} · ${KIND_WORD[opKind(t.op)]}${t.n > 1 ? ' ×' + t.n : ''} · ${t.open && t.agent.awake ? 'now' : ago(t.at, now)}`)), n.bases.length ? h('div', { class: 'tr' }, 'home folder of ' + n.bases.map((a) => a.title).join(', ')) : null];
	}
	return null;
}
document.addEventListener('pointermove', (e) => { if (e.pointerType === 'touch' || !S.data) return; const k = tipFor(e.target, e); if (k) showTip(e, k.filter(Boolean)); else $('tip').hidden = true; });
document.documentElement.addEventListener('mouseleave', () => { $('tip').hidden = true; M.hover = null; M.hoverAgent = null; M.hoverDir = null; }); addEventListener('blur', () => { $('tip').hidden = true; });
document.addEventListener('click', (e) => {
	if (e.target.closest('#panel') || e.target.closest('#zoomout') || S.panned) return; // a pan is not a click
	const nd = e.target === cv ? hitNet(e) : null; if (nd) { if (isWeb(nd.q.nt.url) && !matchMedia('(hover: none)').matches) nativeOpen(nd.q.nt.url, '_blank', 'noopener,noreferrer'); else select('e:' + nd.e.key); return; } /* with no hover (a phone) the address was never shown: open the site's panel, the link is a row there */
	const en = e.target === cv ? hitEnd(e) : null; if (en) return select(S.sel === 'e:' + en.key ? null : 'e:' + en.key);
	const tool = e.target === cv ? (hitCall(e)?.tl || hitTool(e)) : null; if (tool) return select(S.sel === 'a:' + tool.own.a.id ? null : 'a:' + tool.own.a.id);
	const sat = e.target === cv ? hitSat(e) : null, ch = e.target.closest('.char .in'), lane = e.target.closest('.lane'), pt = e.target === cv && !sat ? hitPoint(e) : null;
	if (sat) return select(S.sel === 'a:' + sat.A.a.id ? null : 'a:' + sat.A.a.id);
	let key = null;
	if (ch) key = ch._key; else if (lane) key = lane._key; else if (pt) key = pt.full ? 'p:' + pt.full : null;
	select(key === S.sel ? null : key);
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') select(null); });
function select(key) { S.sel = key; $('tip').hidden = true; if (S.data) render(S.data, true); }

// a local file opens in build's viewer, a file on another machine too (host:/path), a web place its site; a service has no page
function fileHref(p) {
	if (p[0] !== '@') return '/#/view?p=' + encodeURIComponent(p);
	const i = p.indexOf(':'), where = p.slice(1, i), rest = p.slice(i + 1);
	if (where === 'web') return /^[\w.-]+\.[a-z]{2,}(\/|$)/i.test(rest) ? 'https://' + rest : null;
	const pl = PLACES.get('at:' + where); /* another machine's file opens in build's viewer over ssh; a service has no page */
	return /^[\w.-]+$/.test(where) && (pl ? pl.kind === 'machine' || pl.kind === 'lan' : /[.\d]/.test(where)) && rest ? '/#/view?p=' + encodeURIComponent(where + ':/' + rest) : null;
}
function callMix(calls) {
	const n = {}; for (const c of calls) n[c.kind] = (n[c.kind] || 0) + 1;
	const ks = KINDS.filter((k) => n[k]), total = calls.length || 1;
	return [h('div', { class: 'mix' }, ks.map((k) => h('i', { class: 'k-' + k, style: `width:${100 * n[k] / total}%` }))), h('div', { class: 'mixl' }, ks.map((k) => h('span', {}, glyph(k, 9), `${n[k]} ${KIND_WORD[k]}`)))];
}
function byProvider(calls) {
	const m = new Map(); for (const c of calls) { const p = c.tool === 'Bash' ? (c.host ? 'Remote machines' : 'Shell') : providerOf(c.tool); let g = m.get(p); if (!g) m.set(p, g = new Map()); const k = c.tool === 'Bash' ? c.host || c.cmd || 'shell' : c.tool.startsWith('mcp__') ? c.tool.split('__').slice(2).join('_') : c.tool; const x = g.get(k) || { n: 0, kind: c.kind }; x.n++; g.set(k, x); }
	return [...m].sort((x, y) => (x[0] === 'Claude Code' ? -1 : y[0] === 'Claude Code' ? 1 : x[0] < y[0] ? -1 : 1)).map(([p, g]) => h('div', { class: 'prov' }, h('b', {}, p), ...[...g].sort((x, y) => y[1].n - x[1].n).map(([k, x]) => h('span', {}, glyph(x.kind, 9), `${k} ${x.n}`))));
}
function drawPanel(d) {
	const P = $('panel'), key = S.sel, keep = P.scrollTop, think = [...P.querySelectorAll('.think')].map((e) => e.scrollTop);
	const sl = getSelection(); if (key && key === P._key && sl && !sl.isCollapsed && P.contains(sl.anchorNode)) return; // he is selecting text in it
	if (!key) { P.hidden = true; P._key = null; return; }
	const close = h('button', { class: 'px', type: 'button', 'aria-label': 'Close', onclick: () => select(null) }, '×');
	let kids = null;
	if (key.startsWith('e:')) {
		const en = M.ends?.get(key.slice(2));
		if (!en) kids = [h('h2', {}, key.slice(2)), h('div', { class: 'psub' }, 'Nothing is talking to it now.')];
		else { const links = siteLinks(en, 40), hs = en.hist, many = true, st = en.all;
			kids = [h('h2', {}, en.name), h('div', { class: 'psub' }, en.ips.size ? `${[...en.ips].slice(0, 4).join(', ')} · port ${[...en.ports].slice(0, 3).join(', ')} · ${en.lan ? 'local network' : 'internet'}` : en.lan ? 'another machine' : 'no connection open now'),
				hs ? [h('h3', {}, 'Traffic'), h('div', { class: 'psub' }, sparkline(hs.s, 220, 28, '#c4a7f5')), h('div', { class: 'psub' }, `now ↓ ${fmtRate(en.rx)} ↑ ${fmtRate(en.tx)} · ↓ ${fmtBytes(hs.rx)} ↑ ${fmtBytes(hs.tx)} since this page opened`)] : null,
				st ? [h('h3', {}, 'All time'), h('div', { class: 'psub' }, `${st.n} call${st.n > 1 ? 's' : ''}${st.fails ? ` · ${st.fails} failed` : ''} · first ${ago(st.first, d.now)} · last ${ago(st.last, d.now)}`), st.chats.filter((c0) => !en.users.some((u) => u.a.id === c0.id)).slice(0, 6).map((c0) => h('button', { class: 'row', type: 'button', onclick: () => { if (d.agents.some((x) => x.id === c0.id)) select('a:' + c0.id); else nativeOpen('/#/s/' + encodeURIComponent(c0.id), '_blank', 'noopener'); } }, h('span', { class: 'rl' }, c0.title || c0.id.slice(0, 8)), h('span', { class: 'ra' }, `${c0.n} call${c0.n > 1 ? 's' : ''} · ${ago(c0.at, d.now)}`)))] : null,
				en.users.length ? h('h3', {}, 'Using it now') : null, en.users.map((u) => { const b = hs?.by.get(u.a.id), nc = (en.calls || []).filter((q) => q.a === u.a).length; return h('button', { class: 'row', type: 'button', onclick: () => select('a:' + u.a.id) }, h('span', { class: 'rl', style: 'color:' + colorOf(hueOf(u.a.id, u.a.mark)) }, u.a.title), h('span', { class: 'ra' }, `${nc ? nc + ' call' + (nc > 1 ? 's' : '') + ' · ' : ''}${b && b.rx + b.tx > 0 ? `↓ ${fmtBytes(b.rx)} ↑ ${fmtBytes(b.tx)}` : u.n ? u.n + ' open' : ''}`)); }),
				en.fails?.length ? [h('h3', {}, 'Failed'), en.fails.slice(0, 5).map((q) => h('div', { class: 'psub bad' }, `${q.nt.what} · ${ago(q.at, d.now)}${q.c.errText ? ': ' + clipT(q.c.errText, 140) : ''}`))] : null,
				h('h3', {}, 'Links'), links.length ? links.map((l) => linkRow(l, d.now, many)) : h('div', { class: 'psub' }, 'No links: only addresses and byte counts are known for this one.')]; }
	} else if (key.startsWith('p:')) {
		const path = key.slice(2), rows = [];
		for (const a of d.agents) for (const t of a.touches) if (t.path === path) rows.push({ ...t, agent: a });
		const dir = S.rects.get(path)?.dir;
		kids = [h('h2', {}, path[0] === '@' ? placeLabel(path) : path.split('/').pop() || path), h('div', { class: 'psub' }, path[0] === '@' ? (placeOfPath(path).web ? 'web' : 'elsewhere') + ' · ' + placeOfPath(path).group : path), rows.length || !M.histBy?.get(path) ? h('h3', {}, 'Touched by') : null,
			rows.length || M.histBy?.get(path) ? rows.slice(0, 40).map((t) => h('button', { class: 'row', type: 'button', onclick: () => select('a:' + t.agent.id) }, glyph(opKind(t.op), 11), h('span', { class: 'rl', style: 'color:' + colorOf(hueOf(t.agent.id, t.agent.mark)) }, t.agent.title + (t.by ? ' › subagent' : '')), h('span', { class: 'ra' }, `${t.tool} · ${t.open && t.agent.awake ? 'now' : ago(t.at, d.now)}`))) : h('div', { class: 'psub' }, 'Nothing recent.'),
			(() => { const hf = M.histBy?.get(path); return hf ? [h('h3', {}, 'All time'), h('div', { class: 'psub' }, `${hf.n} call${hf.n > 1 ? 's' : ''}${hf.e ? ` · ${hf.e} change${hf.e > 1 ? 's' : ''}` : ''} · ${hf.nchats} chat${hf.nchats > 1 ? 's' : ''} · first ${ago(hf.first, d.now)} · last ${ago(hf.last, d.now)}`), hf.chats.map((c0) => h('button', { class: 'row', type: 'button', onclick: () => { if (d.agents.some((x) => x.id === c0.id)) select('a:' + c0.id); else nativeOpen('/#/s/' + encodeURIComponent(c0.id), '_blank', 'noopener'); } }, h('span', { class: 'rl' }, c0.title || c0.id.slice(0, 8)), h('span', { class: 'ra' }, `${c0.n} call${c0.n > 1 ? 's' : ''} · ${ago(c0.last, d.now)}`)))] : null; })(),
			(() => { const st = path[0] === '@' && (d.sites || []).find((x) => x.path === path); return st?.links?.length ? [h('h3', {}, 'Links'), st.links.slice(0, 8).map((l) => linkRow(l, d.now))] : null; })(), /* a site from the ledger: the pages its calls reached */
			fileHref(path) ? h('a', { class: 'go', href: fileHref(path), target: '_blank', rel: 'noopener' }, path.startsWith('@web:') ? 'Open the site' : dir ? 'Open the folder' : 'Open the file') : null];
		P.style.removeProperty('--c');
	} else {
		const [kind, id, subId] = key.split(':'), a = d.agents.find((x) => x.id === id);
		if (!a) { S.sel = null; P.hidden = true; return; }
		const color = colorOf(hueOf(a.id, a.mark)); P.style.setProperty('--c', color);
		const sub = kind === 's' ? a.subagents.find((s) => s.id === subId) : null;
		if (kind === 's' && !sub) { S.sel = 'a:' + a.id; return drawPanel(d); } // it finished: show the chat it worked for
		const plan = planOf(a, sub ? sub.id : null), MARK = { completed: '✓', in_progress: '▸', pending: '○' };
		const calls = a.calls.filter((c) => kind === 's' ? c.by === subId : true), hist = S.hist.get(a.id) || [];
		const files = []; for (const t of a.touches) { if (kind === 's' && t.by !== subId) continue; if (!files.some((f) => f.path === t.path)) files.push(t); }
		kids = [
			h('h2', {}, miniIdent(a, 22), sub ? sub.desc : a.title),
			h('div', { class: 'psub' }, sub ? `subagent of ${a.title}${sub.agent ? ' · ' + sub.agent : ''}` : `${stateWord(a)}${a.awake ? '' : ', last active ' + ago(a.lastAt, d.now)} · ${a.account || ''}${a.model ? ' · ' + a.model : ''} · ${a.cwd || ''}`),
			sub ? null : h('div', { class: 'stats' },
				h('div', { class: 'stat' }, h('div', { class: 'sv' }, fmtCpu(a.cpu)), h('div', { class: 'sl' }, a.cpuTools != null ? `CPU · its tools ${fmtCpu(a.cpuTools)}${a.procs ? ` in ${a.procs} processes` : ''}` : 'CPU (100% = one core)'), sparkline(hist.map((x) => x.cpu || 0), 130, 22, '#f2c94c')),
				h('div', { class: 'stat' }, h('div', { class: 'sv' }, fmtRam(a.ram)), h('div', { class: 'sl' }, 'RAM, with everything it runs'), sparkline(hist.map((x) => x.ram || 0), 130, 22, '#8fb8f2')),
				a.io ? h('div', { class: 'stat' }, h('div', { class: 'sv' }, fmtRate(a.io.read + a.io.write)), h('div', { class: 'sl' }, `Disk · read ${fmtRate(a.io.read)}, write ${fmtRate(a.io.write)}`), sparkline(hist.map((x) => x.io || 0), 130, 22, '#d9cdb4')) : null,
				a.net ? h('div', { class: 'stat' }, h('div', { class: 'sv' }, fmtRate(a.net.rx + a.net.tx)), h('div', { class: 'sl' }, `Network · ↓ ${fmtRate(a.net.rx)}, ↑ ${fmtRate(a.net.tx)}`), sparkline(hist.map((x) => x.net || 0), 130, 22, '#c4a7f5')) : null),
			sub ? [sub.prompt ? [h('h3', {}, 'Its task'), h('div', { class: 'think' }, sub.prompt)] : null, sub.said ? [h('h3', {}, 'Latest words'), h('div', { class: 'think' }, sub.said)] : null] : [
				(() => { const ls = linksOf(agentNet(a, d.now), 12); return ls.length ? [h('h3', {}, 'Links'), ls.map((l) => linkRow(l, d.now, false))] : null; })(),
				a.caption?.now ? [h('h3', {}, a.caption.stale ? 'Doing · a moment ago' : 'Doing'), h('div', { class: 'pcap' }, a.caption.now), ...Object.entries(a.caption.folders || {}).slice(0, 5).map(([dir, t]) => h('div', { class: 'pcapf' }, h('span', { title: dir }, dir.split('/').filter(Boolean).slice(-2).join('/') + '/'), t))] : null,
				a.thinking ? [h('h3', {}, `Thinking · ${ago(a.thinking.at, d.now)}`), h('div', { class: 'think' }, a.thinking.text)] : null,
				a.said ? [h('h3', {}, `Said · ${ago(a.said.at, d.now)}`), h('div', { class: 'think' }, a.said.text)] : null],
			plan.length ? [h('h3', {}, `Subtasks (${plan.filter((t) => t.status === 'completed').length} of ${plan.length} done)`), plan.map((t) => h('div', { class: 'row st-' + t.status }, h('span', { class: 'stm' }, MARK[t.status]), h('span', { class: 'rl' }, t.text)))] : null,
			!sub && a.subagents.length ? [h('h3', {}, 'Subagents'), a.subagents.map((s) => h('button', { class: 'row', type: 'button', onclick: () => select(`s:${a.id}:${s.id}`) }, glyph('agent', 11), h('span', { class: 'rl' }, s.desc), h('span', { class: 'ra' }, [s.agent, s.background ? 'background' : '', s.lastTool].filter(Boolean).join(' · '))))] : null,
			!sub && (a.tasks.length || a.progress.length) ? [h('h3', {}, 'Background'), a.tasks.map((t) => h('div', { class: 'row' }, glyph('command', 11), h('span', { class: 'rl' }, t.description || t.type), h('span', { class: 'ra' }, ago(t.since, d.now)))), a.progress.map((p) => h('div', { class: 'row' }, glyph('plan', 11), h('span', { class: 'rl' }, p.label || 'progress'), h('span', { class: 'ra' }, p.frac != null ? Math.round(p.frac * 100) + '%' : '')))] : null,
			!sub && a.conns?.length ? [h('h3', {}, `Connections (${a.conns.reduce((n, c) => n + c.n, 0)})`), a.conns.map((c) => h('div', { class: 'row', title: `${c.ip}:${c.port}${c.ptr ? ' · ' + c.ptr : ''}` }, glyph('web', 11), h('span', { class: 'rl' }, `${c.name}${c.name === c.ip ? '' : '  ' + c.ip}:${c.port}`), h('span', { class: 'ra' }, `${c.n > 1 ? c.n + ' · ' : ''}↓${fmtRate(c.rx)} ↑${fmtRate(c.tx)}`)))] : null,
			!sub && a.kids?.length ? [h('h3', {}, `Processes (${a.kids.length})`), a.kids.slice().sort((x, y) => (y.cpu || 0) - (x.cpu || 0) || y.rss - x.rss).slice(0, 12).map((k) => h('div', { class: 'row', title: k.cmd + (k.files?.length ? '\nopen: ' + k.files.join('\nopen: ') : '') }, glyph('command', 11), h('span', { class: 'rl', style: `padding-left:${Math.max(0, (k.depth || 1) - 1) * 10}px` }, k.cmd), h('span', { class: 'ra' }, `${fmtCpu(k.cpu)} · ${fmtRam(k.rss)}${k.files?.length ? ' · ' + k.files.length + ' open' : ''}`)))] : null,
			h('h3', {}, `Tool calls (${calls.length} recent)`), callMix(calls), byProvider(calls),
			calls.slice(0, 14).map((c) => h('div', { class: 'row' }, glyph(c.kind, 11), h('span', { class: 'rl' }, c.label || c.tool), h('span', { class: 'ra' }, `${c.err ? 'failed · ' : ''}${c.open && a.awake ? 'running' : ago(c.at, d.now)}`))),
			files.length ? [h('h3', {}, 'Files'), files.slice(0, 16).map((t) => h(fileHref(t.path) ? 'a' : 'div', { class: 'row', href: fileHref(t.path), target: '_blank', rel: 'noopener', title: t.path }, glyph(opKind(t.op), 11), h('span', { class: 'rl' }, a.cwd && t.path.startsWith(a.cwd + '/') ? t.path.slice(a.cwd.length + 1) : t.path), h('span', { class: 'ra' }, t.open && a.awake ? 'now' : ago(t.at, d.now))))] : null,
			h('a', { class: 'go', href: '/#/s/' + a.id, target: '_blank', rel: 'noopener' }, 'Open the chat')
		];
	}
	P.replaceChildren(close, ...kids.flat(5).filter(Boolean)); P.hidden = false;
	if (P._key === key) { P.scrollTop = keep; P.querySelectorAll('.think').forEach((e, i) => { e.scrollTop = think[i] || 0; }); } else P.scrollTop = 0;
	P._key = key;
}

function render(d, again) {
	S.data = d;
	for (const src of [S.past?.places, d.places]) for (const [k, v] of Object.entries(src || {})) PLACES.set(k, v);
	const st = $('stage'), w = st.clientWidth, hh = st.clientHeight;
	$('empty').hidden = d.agents.length > 0;
	if (!again) for (const id of S.hist.keys()) if (!d.agents.some((a) => a.id === id)) S.hist.delete(id);
	if (!again) for (const a of d.agents) { const hist = S.hist.get(a.id) || []; hist.push({ cpu: a.cpu, ram: a.ram, io: a.io ? a.io.read + a.io.write : 0, net: a.net ? a.net.rx + a.net.tx : 0 }); if (hist.length > 90) hist.shift(); S.hist.set(a.id, hist); }
	for (const a of d.agents) if (!a._pt) { a._pt = true; for (const k of a.kids || []) for (const f of k.files || []) a.touches.push({ path: f, op: 'bash', tool: k.name, at: d.now, open: (k.cpu || 0) > .5 || k.age < 40, by: null, proc: k.pid }); }
	meshUpdate(d); drawChars(d); drawTrails(d, d.now); if (!BG) { drawLanes(d); drawTop(d); drawPanel(d); } /* the background shows the map alone */
	if (!again) { sparks(d); S.first = false; }
}

/* ----- data ----- */
let asking = false;
async function tick() {
	if (off() || asking) return;
	asking = true;
	let d = null;
	try {
		d = DEMO ? demo() : await (await fetch('/api/viz', { cache: 'no-store', signal: AbortSignal.timeout(8000) })).json();
		if (!d || !Array.isArray(d.agents)) throw new Error(d?.error || 'bad answer');
		S.err = 0;
	} catch (e) { d = null; if (++S.err >= 2) { $('sum').textContent = 'Not connected: ' + (e.message || e); $('sum').className = 'sum off'; } }
	finally { asking = false; }
	if (d) try { render(d); window.vizError = null; } catch (e) { window.vizError = String(e?.stack || e); console.error(e); $('sum').textContent = 'Could not draw: ' + (e.message || e); $('sum').className = 'sum off'; }
}
/* names are off by default (Ben, 2026-11-18: "don't show labels by default"): characters, files and folders are unnamed until
   hovered or selected; the "names" button or L shows them all (kept per browser) */
// the directory tree can be switched off (the "tree" button or T; kept per browser, on unless switched off)
S.tree = true; try { S.tree = localStorage.getItem('viz-tree') !== '0'; } catch {}
function setTree(on) { S.tree = on; $('tree').setAttribute('aria-pressed', on); try { localStorage.setItem('viz-tree', on ? '1' : '0'); } catch {} }
$('tree').addEventListener('click', () => setTree(!S.tree)); $('tree').setAttribute('aria-pressed', S.tree);
document.addEventListener('keydown', (e) => { if ((e.key === 't' || e.key === 'T') && !e.ctrlKey && !e.metaKey && !e.altKey) setTree(!S.tree); });
function setLabels(on) { document.body.classList.toggle('labels', on); $('labels').setAttribute('aria-pressed', on); try { localStorage.setItem('viz-labels', on ? '1' : '0'); } catch {} if (S.data) render(S.data, true); }
$('labels').addEventListener('click', () => setLabels(!document.body.classList.contains('labels')));
document.addEventListener('keydown', (e) => { if ((e.key === 'l' || e.key === 'L') && !e.ctrlKey && !e.metaKey && !e.altKey) setLabels(!document.body.classList.contains('labels')); });
{ let on = false; try { on = localStorage.getItem('viz-labels') === '1'; } catch {} if (on) setLabels(true); }
// the density knob (Ben, 2026-11-18: "add a density knob on the page"): the slider, or [ and ]; kept per browser; the levels are DENSITY at the top
S.density = 3; try { const v = Number(localStorage.getItem('viz-density')); if (DENSITY[v]) S.density = v; } catch {}
/* How large the process satellites are drawn (Ben, 2026-11-18: "make the satellites a bit bigger, or on a slider so we can
   see their activity a bit more"): a slider beside density, 1x to 4x, 1.8x unless changed (it was 1x), kept per browser. */
/* the history slider: how far back the map goes (kept per browser). 0 = the last hour, 1 = six hours (the live feed alone),
   2-5 = a day, a week, a month, all time: those ask /api/viz/history every 20 s, and at once when the slider moves */
const HIST_STEPS = [['1 h', 3600_000], ['6 h', null], ['1 day', 86400_000], ['1 week', 7 * 86400_000], ['1 month', 30 * 86400_000], ['all time', 0]];
S.histIdx = 1; try { const raw = localStorage.getItem('viz-hist'), v = Number(raw); if (raw != null && raw !== '' && v >= 0 && v <= 5 && Number.isInteger(v)) S.histIdx = v; } catch {}
let histAsking = 0, histAt = 0, histSeq = 0;
async function loadHist(force) {
	if (S.histIdx < 2) { S.past = null; return; }
	if (off() || (!force && (histAsking || Date.now() - histAt < 20_000))) return; const seq = ++histSeq; histAsking++; histAt = Date.now(); /* a forced call (the slider moved) overtakes one in flight */
	const idx = S.histIdx, win = HIST_STEPS[idx][1], max = Math.round(dens().files * 1.5) + 60;
	try { const r = DEMO ? demoHist(win) : await (await fetch(`/api/viz/history?since=${win ? Date.now() - win : 0}&max=${max}`, { cache: 'no-store', signal: AbortSignal.timeout(15000) })).json(); if (seq === histSeq && idx === S.histIdx && Array.isArray(r?.files)) { S.past = r; if (S.data) render(S.data, true); if (r.building?.left) histAt = Date.now() - 16_000; /* still reading transcripts: look again soon */ } }
	catch {} finally { histAsking--; }
}
function setHist(v) { v = Math.max(0, Math.min(5, Math.round(v))); $('hist').value = v; $('histl').textContent = HIST_STEPS[v][0]; if (v === S.histIdx && (v < 2 || S.past)) return; S.histIdx = v; try { localStorage.setItem('viz-hist', v); } catch {} S.past = null; /* the old window's files do not stand under the new label */ if (S.data) render(S.data, true); loadHist(true); }
$('hist').value = S.histIdx; $('histl').textContent = HIST_STEPS[S.histIdx][0]; $('hist').addEventListener('input', (e) => setHist(Number(e.target.value)));
document.addEventListener('keydown', (e) => { if (e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|TEXTAREA)$/.test(e.target.tagName || '')) return; if (e.key === ',') setHist(S.histIdx - 1); else if (e.key === '.') setHist(S.histIdx + 1); });
setTimeout(() => loadHist(true), 600);
function demoHist(win) { // made-up older work, for ?demo=1
	const now = Date.now(), ws = '/srv/workspace', names = ['build-harness/app/lib/search.mjs', 'build-harness/app/lib/term.mjs', 'build-harness/app/public/terminal/term.js', 'build-harness/docs/DESIGN.md', 'build-harness/deploy/build.service', 'birch-agent/agent/replay.py', 'birch-agent/agent/env/minimap.py', 'birch-agent/logs/eval.md', 'ios-voice/Voice/Engine.swift', 'ios-voice/Voice/Bar.swift', 'ios-voice/README.md', 'tools/notify/notify', 'tools/cjob/cjob', 'pages/build-themes/index.html', 'trading-bot/bot/strategy.py', 'trading-bot/bot/broker.py', 'trading-bot/tests/test_strategy.py', 'trading-bot/README.md'];
	const files = names.map((nm, k) => { const age = (2 + k * k * 1.7) * 3600_000, e = k % 3 ? 2 + (k * 7) % 9 : 0; return { path: ws + '/' + nm, n: 4 + (k * 13) % 40, r: 3 + k % 7, e, c: k % 4, s: 1, lines: e * 14, first: now - age - 5 * 86400_000, last: now - age, nchats: 1 + k % 4, chats: [{ id: 'old-chat-' + (k % 5), title: ['Sidebar search', 'Terminal in build', 'Replay buffer', 'Voice bar on iPhone', 'Backtest the strategy'][k % 5], n: 3 + k, last: now - age }] }; }).filter((f) => !win || now - f.last < win);
	return { since: win ? now - win : 0, files, all: files.length, chats: 5, building: { left: 0, total: 5, read: 5 } };
}
S.sats = 1.8; try { const v = Number(localStorage.getItem('viz-sats')); if (v >= 1 && v <= 4) S.sats = v; } catch {}
$('sats').value = S.sats; $('sats').addEventListener('input', (e) => { S.sats = Math.max(1, Math.min(4, Number(e.target.value) || 1.8)); try { localStorage.setItem('viz-sats', S.sats); } catch {} });
function setDensity(v) { v = Math.max(1, Math.min(5, Math.round(v) || 3)); $('density').value = v; if (v === S.density) return; S.density = v; try { localStorage.setItem('viz-density', v); } catch {} if (S.data) render(S.data, true); }
$('density').value = S.density; $('density').addEventListener('input', (e) => setDensity(Number(e.target.value)));
document.addEventListener('keydown', (e) => { if ((e.key === '[' || e.key === ']') && !e.ctrlKey && !e.metaKey && !e.altKey) setDensity(S.density + (e.key === ']' ? 1 : -1)); });
/* A new version installs without a restart, and this page used to keep running the old script until refreshed by hand (Ben
   went on seeing an outline that had been removed two installs before). Every 20 s it asks for its own script's ETag and
   reloads when that has changed; not while a panel is open or the view is zoomed, so nothing is pulled from under him. */
let scriptTag = null;
async function checkVersion() {
	if (off() || DEMO && location.protocol === 'file:') return;
	try { const r = await fetch(document.currentScript?.src || new URL('viz.js', location.href), { method: 'HEAD', cache: 'no-store' }), tag = r.headers.get('etag') || r.headers.get('last-modified'); if (!tag) return; if (scriptTag == null) scriptTag = tag; else if (tag !== scriptTag) { if (!S.sel && V.z === 1) location.reload(); else $('sum').textContent = 'A new version is ready: close the panel or reset the zoom to load it'; } } catch {}
}
checkVersion();
// the legend is long, so it stays folded behind the "key" button (K) unless asked for; kept per browser
function setKey(on) { document.body.classList.toggle('key', on); $('key').setAttribute('aria-pressed', on); try { localStorage.setItem('viz-key', on ? '1' : '0'); } catch {} requestAnimationFrame(() => S.data && render(S.data, true)); }
$('key').addEventListener('click', () => setKey(!document.body.classList.contains('key')));
document.addEventListener('keydown', (e) => { if ((e.key === 'k' || e.key === 'K') && !e.ctrlKey && !e.metaKey && !e.altKey) setKey(!document.body.classList.contains('key')); });
{ let on = false; try { on = localStorage.getItem('viz-key') === '1'; } catch {} if (on) document.body.classList.add('key'); $('key').setAttribute('aria-pressed', on); }
legend(); tick();
// the polling timers, cleared while paused (build's pause) and armed again on resume
const TIMERS = []; const armTimers = () => TIMERS.push(setInterval(tick, POLL_MS), setInterval(() => loadHist(false), 5000), setInterval(checkVersion, 20_000)); armTimers();
// in build (see EMBED and BG at the top): pause and resume from build, and the #/viz page's way back
const nativeOpen = (url, name, features) => { try { if (parent !== window && /^(mac|windows)$/.test(parent.buildNative?.platform || '')) { parent.postMessage({ t: 'frame-open', url: String(url), name, features }, location.origin); return true; } } catch {} return window.open(url, name, features); }; // in the Mac/Windows apps a frame may not open windows itself: build's page opens them (js/frame-open.js)
const toBuild = (m) => { if (parent !== window) parent.postMessage({ t: 'viz', ...m }, location.origin); };
addEventListener('message', (e) => {
	if (e.origin !== location.origin || e.source !== parent || e.data?.t !== 'viz') return;
	if (e.data.a === 'pause') { PAUSED = true; TIMERS.splice(0).forEach(clearInterval); }
	else if (e.data.a === 'resume' && PAUSED) { PAUSED = false; Q.t = 0; Q.acc = 0; Q.n = 0; M.last = 0; if (!RAF) RAF = requestAnimationFrame(frame); if (!TIMERS.length) armTimers(); tick(); loadHist(false); checkVersion(); }
});
if (EMBED) {
	$('top').prepend(h('button', { id: 'vmenu', class: 'tog vbtn', type: 'button', title: 'Chats', 'aria-label': 'Chats', onclick: () => toBuild({ a: 'menu' }) }, '\u2630'));
	$('top').append(h('button', { id: 'vclose', class: 'tog vbtn', type: 'button', title: 'Back to the chat (Esc)', 'aria-label': 'Back to the chat', onclick: () => toBuild({ a: 'close' }) }, '\u2715'));
	// Esc with nothing selected goes back (runs before the panel's own Esc handler, which clears the selection)
	document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !S.sel && !e.ctrlKey && !e.metaKey && !e.altKey) toBuild({ a: 'close' }); }, true);
	// "Open the chat" and file links point at build (/#/s/<id>, /#/view?p=…): open them in build itself, not in a new tab or inside this frame
	document.addEventListener('click', (e) => {
		const a = e.target.closest?.('a[href]'); if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
		const u = new URL(a.href, location.href); if (u.origin !== location.origin || u.pathname !== '/' || !u.hash.startsWith('#/')) return;
		e.preventDefault(); e.stopPropagation(); toBuild({ a: 'go', hash: u.hash });
	}, true);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
let rz = 0; addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(() => { if (S.data) render(S.data, true); setView(V.z, V.x, V.y); }, 120); });

/* made-up agents for ?demo=1: three chats and a subagent wandering over a small project tree */
let D = null;
function demo(at) {
	const now = at || Date.now(), ws = '/srv/workspace', home = '/home/me';
	if (!D) {
		const files = ['app/server.mjs', 'app/lib/chat.mjs', 'app/lib/board.mjs', 'app/lib/voice.mjs', 'app/lib/viz.mjs', 'app/public/app.js', 'app/public/app.css', 'app/public/index.html', 'app/test/board.test.mjs', 'app/test/voice.test.mjs', 'deploy/deploy.sh', 'CLAUDE.md'].map((f) => ws + '/build-harness/' + f)
			.concat(['agent/policy.py', 'agent/train.py', 'agent/env/screen.py', 'logs/training.md', 'configs/ppo.yaml'].map((f) => ws + '/birch-agent/' + f), [home + '/.claude/CLAUDE.md', home + '/notes/todo.md', '/tmp/out/report.json']);
		const mk = (id, title, cwd, pool) => ({ id, title, cwd, account: 'personal', mark: null, state: 'running', awake: true, working: true, since: now, activity: null, model: 'opus', lastAt: now, thinking: null, said: null, touches: [], calls: [], subagents: [], plan: [], kids: [], tasks: [], progress: [], cpu: 5, ram: 3e8, pool });
		D = { n: 0, files, agents: [mk('7b3c11ec-demo-0001', 'Agent visualizer prototype', ws + '/build-harness', files.slice(0, 12)), mk('k9-demo-0003', 'Fix voice echo guard', ws + '/build-harness', files.slice(1, 10)), mk('b1-demo-0002', 'Train policy v7', ws + '/birch-agent', files.slice(12))] };
		const nc = (id, kind, tool, label, ago0, net, extra = {}) => ({ id: 'net-' + id, kind, tool, label, ago0, at: now - ago0, open: false, err: false, by: null, dur: 900, net, ...extra });
		D.netSeed = [nc('a', 'web', 'WebFetch', 'docs.anthropic.com', 50_000, [{ host: 'docs.anthropic.com', site: 'docs.anthropic.com', url: 'https://docs.anthropic.com/en/api/messages', what: 'fetched the page' }]),
			nc('b', 'web', 'WebSearch', 'safari css filter performance', 140_000, [{ host: 'Web search', site: 'Web search', url: 'https://duckduckgo.com/?q=safari%20css%20filter%20performance', what: 'searched: safari css filter performance', search: true }]),
			nc('c', 'command', 'Bash', 'gh pr view 12', 200_000, [{ host: 'github.com', site: 'GitHub', url: 'https://github.com/example/build-harness/pull/12', what: 'gh pr view #12', git: true }], { cmd: 'git' }),
			nc('d', 'command', 'Bash', 'npm install playwright', 320_000, [{ host: 'www.npmjs.com', site: 'npm', url: 'https://www.npmjs.com/package/playwright', what: 'npm: playwright' }], { cmd: 'node' }),
			nc('e', 'command', 'Bash', 'curl api.example.com', 90_000, [{ host: 'api.example.com', site: 'api.example.com', url: 'https://api.example.com/v1/status', what: 'requested by a command' }], { cmd: 'net', err: true, errText: 'curl: (6) Could not resolve host: api.example.com' })];
		D.agents[0].caption = { now: 'Adding folder nodes to the agent map and testing them', folders: { [ws + '/build-harness/app/lib']: 'Reading how chats and the board report activity', [ws + '/build-harness/app/public']: 'Reworking the map page and its styles' }, files: { [ws + '/build-harness/app/lib/board.mjs']: 'Checked how cards follow their chats', [ws + '/build-harness/app/server.mjs']: 'Added the feed route for the map' } };
		D.agents[1].caption = { now: 'Chasing why the echo guard drops real speech', folders: { [ws + '/build-harness/app/lib']: 'Tuning the echo check in the voice code' }, files: { [ws + '/build-harness/app/lib/voice.mjs']: 'Loosened the echo match after a failing test' } };
		D.agents[2].caption = { now: 'Training policy v7 and logging each run', folders: { [ws + '/birch-agent/agent']: 'Editing the policy and its training loop' }, files: {} };
		D.agents[0].subagents.push({ id: 'toolu_demo_sub1', desc: 'Review the diff', prompt: 'Review the diff of branch agent-viz for bugs and regressions. Run the unit tests yourself and report findings with file and line.', agent: 'general-purpose', background: false, said: 'Reading chat.mjs for callers of pushStatus.', lastTool: 'Grep', toolUses: 0, since: now });
		D.agents[1].subagents.push({ id: 'toolu_demo_sub2', desc: 'Measure echo delay', prompt: 'Feed the recorded speaker echo to the detector at 0, 120 and 380 ms delay and report how many frames are taken as speech.', agent: 'Explore', background: true, said: null, lastTool: 'Bash', toolUses: 0, since: now });
		const P = (by, ...t) => t.map((text) => ({ text, status: 'pending', by }));
		D.agents[0].plan = [...P(null, 'Feed: touches and calls per chat', 'Treemap of touched files', 'Characters from identicons', 'Timeline lanes', 'Subtasks and subagents', 'Review, merge, deploy'), ...P('toolu_demo_sub1', 'Read the diff', 'Run the tests', 'Write findings')];
		D.agents[1].plan = P(null, 'Reproduce the echo', 'Correlate mic with output', 'Tune the frame count', 'Test with reverb');
		D.agents[2].plan = P(null, 'Check the reward curve', 'Sweep entropy', 'Retrain', 'Write up the log');
		D.agents[2].state = 'idle'; D.agents[2].working = false;
		for (const [id, title, mins, pool] of [['q7-demo-0011', 'Acme timesheet export', 25, files.slice(3, 9)], ['z3-demo-0012', 'Email digest prompt', 140, files.slice(14)]]) {
			const o = mk(id, title, ws + '/build-harness', pool); Object.assign(o, { state: 'asleep', awake: false, working: false, cpu: null, ram: null, lastAt: now - mins * 60_000, idle: true });
			pool.forEach((f, k) => { const at = o.lastAt - k * 40_000; o.calls.push({ id: id + k, kind: k % 2 ? 'read' : 'edit', tool: k % 2 ? 'Read' : 'Edit', label: f.split('/').pop(), at, open: false, err: false, by: null }); o.touches.push({ path: f, op: k % 2 ? 'read' : 'edit', call: id + k, tool: 'x', at, open: false, by: null }); });
			D.agents.push(o);
		}
		D.far = ['@laptop.lan:Users/me/Desktop/notes.md', '@work-mac:Users/me/timesheets/export.csv', '@web:docs.anthropic.com/en', '@web:github.com/anthropics', '@web:mail.google.com/search_threads', '@web:drive.google.com/read_file_content'];
		D.places = { 'at:laptop.lan': { name: 'laptop.lan', group: 'Machines', kind: 'machine', web: false }, 'at:work-mac': { name: 'work-mac', group: 'Machines', kind: 'machine', web: false }, 'web:docs.anthropic.com': { name: 'docs.anthropic.com', group: 'Anthropic', kind: 'web', web: true }, 'web:github.com': { name: 'github.com', group: 'GitHub', kind: 'web', web: true }, 'web:mail.google.com': { name: 'mail.google.com', group: 'Google', kind: 'web', web: true }, 'web:drive.google.com': { name: 'drive.google.com', group: 'Google', kind: 'web', web: true } };
		for (let t = now - 8 * 60_000; t < now; t += 9000) demo(t); // a past to look at
	}
	const THINK = ['The treemap should keep its tiles in place as new files arrive, so sort children by name rather than by weight.', 'The echo guard needs twenty confirmed frames. Check whether the correlation window covers the reverb tail.', 'Reward has plateaued since step 40k. Look at the entropy coefficient before touching the network.'];
	const TOOLS = [['Read', 'read', 'read'], ['Edit', 'edit', 'edit'], ['Write', 'write', 'write'], ['Grep', 'search', 'search'], ['Bash', 'command', 'bash'], ['WebFetch', 'web', null], ['TodoWrite', 'plan', null], ['mcp__claude_ai_Gmail__search_threads', 'other', null], ['mcp__claude_ai_Google_Drive__read_file_content', 'other', null], ['mcp__buildctl__list_chats', 'other', null]];
	const rnd = (n) => Math.floor(Math.random() * n);
	D.n++;
	D.agents.forEach((a, i) => {
		if (a.idle) return;
		for (const c of a.calls) if (c.open && (at || Math.random() < .7)) { c.open = false; c.err = Math.random() < .06; }
		for (const t of a.touches) if (t.open && !a.calls.find((c) => c.id === t.call)?.open) t.open = false;
		a.cpu = Math.max(0, a.cpu * .7 + (a.working ? rnd(160) * Math.random() : 1)); a.cpuTools = a.calls.some((c) => c.open && c.kind === 'command') ? a.cpu * .7 : a.cpu * .1; a.procs = 3;
		if (i === 0) for (const sd of D.netSeed) { sd.at = now - sd.ago0; if (!a.calls.includes(sd)) a.calls.push(sd); }
		{ const run = a.calls.find((c) => c.open && c.kind === 'command'); a.kids = [{ pid: 9000 + i * 10, ppid: null, name: 'node', cmd: 'npm exec @playwright/mcp@latest', cpu: 0, rss: 9e7, age: 900, depth: 1, files: [] }, ...(i === 0 ? [{ pid: 9005, ppid: null, name: 'python', cmd: 'python train.py --epochs 40', cpu: 40 + a.cpu * .4, rss: 6e8, age: 300, depth: 1, files: [a.pool[2]], net: { rx: rnd(2e5), tx: rnd(3e4) } }] : []), ...(run ? [{ pid: 9001 + i * 10 + (D.n % 7), ppid: null, name: 'zsh', cmd: 'zsh -c node --test app/test/*.test.mjs', cpu: 2, rss: 6e6, age: 3, depth: 1, files: [] }, { pid: 9002 + i * 10 + (D.n % 7) * 3, ppid: 1, name: 'node', cmd: 'node --test app/test/*.test.mjs', cpu: a.cpu * .7, rss: 1.2e8 + rnd(3e8), age: 3, depth: 2, files: [a.pool[(D.n + i) % a.pool.length]] }] : [])]; }
		a.context = Math.min(97, (a.context ?? [38, 81, 93][i] ?? 20) + (Math.random() < .2 ? 1 : 0)); a.since = a.working ? (a.since && a.since < now ? a.since : now - [70, 400, 900][i % 3] * 1000) : null; a.progress = a.calls.some((c) => c.open && c.kind === 'command') ? [{ label: 'unit tests', frac: (D.n % 12) / 12, done: false }] : [];
		a.io = { read: a.working && Math.random() < .5 ? rnd(3e6) : 0, write: a.working && Math.random() < .3 ? rnd(8e5) : 0 }; a.net = { rx: a.working ? rnd(4e5) : 0, tx: a.working ? rnd(6e4) : 0 }; a.conns = [{ ip: '160.79.104.10', port: 443, name: 'Anthropic API', kind: 'known', lan: false, rx: a.working ? rnd(3e5) : 0, tx: a.working ? rnd(4e4) : 0, n: 3, pids: [] }, { ip: '192.168.1.21', port: 2049, name: 'nas', kind: 'ptr', lan: true, rx: Math.random() < .3 ? rnd(2e5) : 0, tx: 0, n: 1, pids: [] }, ...(i === 0 ? [{ ip: '140.82.114.4', port: 443, name: 'GitHub', kind: 'known', lan: false, rx: Math.random() < .4 ? rnd(8e4) : 0, tx: Math.random() < .2 ? rnd(2e4) : 0, n: 1, pids: [9005] }] : []), ...(i === 1 ? [{ ip: '104.18.2.1', port: 443, name: 'docs.anthropic.com', kind: 'dns', lan: false, rx: Math.random() < .5 ? rnd(1e5) : 0, tx: 800, n: 2, pids: [] }] : [])]; a.ram = Math.max(2e8, a.ram + (Math.random() - .45) * 4e7 + (i === 2 ? 2e7 : 0));
		for (const by of [null, ...a.subagents.map((x) => x.id)]) { // the plan moves on: one in progress, now and then it is done
			const pl = a.plan.filter((t) => t.by === by), cur = pl.find((t) => t.status === 'in_progress'), next = pl.find((t) => t.status === 'pending');
			if (!cur && next) next.status = 'in_progress'; else if (cur && D.n % 9 === (i * 3) % 9) { cur.status = 'completed'; if (!next) for (const t of pl) t.status = 'pending'; }
		}
		for (const sb of a.subagents) sb.toolUses = a.calls.filter((c) => c.by === sb.id).length;
		if (!a.working) { if (D.n % 40 === 20) { a.working = true; a.state = 'running'; } return; }
		if (i === 1 && D.n % 55 === 30) { a.state = 'requires_action'; } else if (a.state === 'requires_action' && D.n % 55 === 36) a.state = 'running';
		if (a.state !== 'running') return;
		if (Math.random() < .25) a.thinking = { text: THINK[i], at: now };
		const k = 1 + (Math.random() < .3 ? 1 : 0);
		for (let j = 0; j < k && Math.random() < .75; j++) {
			const [tool, kind, op] = TOOLS[[0, 0, 0, 1, 1, 2, 3, 3, 4, 4, 4, 5, 6, 7, 8, 9][rnd(i === 1 ? 16 : 13)]], by = a.subagents[0] && Math.random() < .3 ? a.subagents[0].id : null, id = `c${D.n}-${i}-${j}`;
			const farP = (kind === 'web' || Math.random() < .12) ? D.far[rnd(D.far.length)] : null;
			const path = farP || a.pool[rnd(a.pool.length)], dirp = farP || path.slice(0, path.lastIndexOf('/'));
			a.calls.unshift({ id, kind, tool, ...(tool === 'Bash' ? (i === 2 || Math.random() < .15 ? { cmd: 'net', host: ['laptop.lan', 'work-mac'][rnd(2)] } : { cmd: ['git', 'node', 'node', 'python', 'search', 'files'][rnd(6)] }) : {}), dur: 300 + rnd(9000) * (kind === 'command' ? 3 : 1), label: op ? (kind === 'command' ? 'node --test app/test/*.test.mjs' : kind === 'search' ? 'pushStatus\\(' : path.split('/').pop()) : kind === 'web' ? 'docs.anthropic.com' : '', at: now, open: true, err: false, by });
			if (tool === 'Bash' && a.calls[0].host) a.touches.unshift({ path: `@${a.calls[0].host}:Users/me/${['Desktop/notes.md', 'timesheets/export.csv', 'Library/Logs/app.log'][rnd(3)]}`, op: 'read', call: id, tool, at: now, open: true, by, remote: a.calls[0].host });
			else if (tool === 'Bash' && Math.random() < .7) for (let q = 0; q < 2; q++) a.touches.unshift({ path: a.pool[rnd(a.pool.length)], op: 'bash', call: id, tool, at: now, open: true, by });
			if (op || farP) a.touches.unshift({ lines: op === 'edit' || op === 'write' ? 1 + rnd(120) : undefined, err: Math.random() < .08 || undefined, git: !farP && (op === 'edit' || op === 'write') ? (op === 'write' ? '?' : 'M') : undefined, path: op === 'search' || op === 'bash' ? dirp : path, op: op || 'read', call: id, tool, at: now, open: true, by });
			a.lastAt = now;
		}
		a.calls.length = Math.min(a.calls.length, 120); a.touches.length = Math.min(a.touches.length, 160);
	});
	const sites = [{ site: 'old.example.org', path: '@web:old.example.org', pk: 'web:old.example.org', n: 12, fails: 1, first: now - 9 * 86400_000, last: now - 5 * 3600_000, lan: false, chats: [{ id: 'gone-chat-1', title: 'Compare hosting plans', n: 12, at: now - 5 * 3600_000 }], links: [{ url: 'https://old.example.org/pricing', what: 'fetched the page', n: 3, at: now - 5 * 3600_000, chat: 'Compare hosting plans' }, { url: 'https://old.example.org/docs/limits', what: 'fetched the page', n: 1, at: now - 6 * 3600_000, chat: 'Compare hosting plans' }] }, { site: 'Atlassian', n: 4, fails: 0, first: now - 2 * 86400_000, last: now - 26 * 3600_000, lan: false, chats: [{ id: 'gone-chat-2', title: 'Sprint notes', n: 4, at: now - 26 * 3600_000 }], links: [] }, { site: 'GitHub', n: 31, fails: 2, first: now - 20 * 86400_000, last: now - 200_000, lan: false, chats: [], links: [{ url: 'https://github.com/example/build-harness/issues/4', what: 'gh issue view #4', n: 2, at: now - 3 * 86400_000, chat: 'Triage issues' }] }];
	return { now, sites, places: D.places, cores: 8, home, workspace: ws, host: { cpu: 20 + rnd(30), ram: { percent: 61, used: 2e10, total: 3.3e10 } }, agents: JSON.parse(JSON.stringify(D.agents, (k, v) => k === 'pool' || k === 'idle' ? undefined : v)) };
}
