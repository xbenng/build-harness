// Wall power beside the CPU / RAM / GPU meters at the foot of the sidebar (Ben, 2026-12-10: "add a power meter to the resource bar,
// by CPU and GPU, showing wall power queried from HA"). The server reads a Home Assistant power sensor (lib/wallpower.mjs) and
// /api/host carries it as `power`, with hostmon's CPU package and GPU card watts beside it; no `power` = nothing is drawn, and the
// bar keeps its three columns exactly as before.
// - The cell: "Wall 170 W" over a 6 px sparkline of the last 30 minutes (the same height as a meter's bar, so nothing moves when
//   it appears). Stale (no new report for 5 min, or HA not answering) dims it; an unavailable sensor shows "–".
// - A click, tap, Enter or Space on it opens a detail panel (the hover title says the same in one line, for a mouse): source entity,
//   when it reported, wall vs CPU vs GPU, the 24 h average and, with an electricity price set in Settings, the cost per day.
//   A click outside, Esc or a second tap closes it. The rest of the bar still opens hostmon.
import { h, api, toast, fail } from '/js/core.js';

let SEEN = false; // a power reading has been drawn: Settings then shows the electricity price
const NNBSP = ' ';
const fmtW = (w) => w == null ? '–' : `${w >= 100 ? Math.round(w) : Math.round(w * 10) / 10}${NNBSP}W`;
const fmtAge = (s) => s < 90 ? `${s} s ago` : s < 5400 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`;
const svg = (tag, attrs, kid) => { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); if (kid) e.append(kid); return e; }; // core.js h() makes HTML elements only
const money = (v) => `$${v >= 10 ? v.toFixed(0) : v.toFixed(2)}`;

// a time-scaled step line of [t, w] points over the last `win` ms, ending at `now`, as an SVG path in a 100 x 6 box
export function sparkPath(points, now, win = 30 * 60_000) {
	if (!points?.length) return '';
	const from = now - win, ws = points.map((p) => p[1]);
	let lo = Math.min(...ws), hi = Math.max(...ws);
	if (hi - lo < 20) { const mid = (hi + lo) / 2; lo = mid - 10; hi = mid + 10; } // a flat line stays flat, not noise blown up
	const x = (t) => Math.max(0, Math.min(100, (100 * (t - from)) / win)).toFixed(1), y = (w) => (5.4 - (4.8 * (w - lo)) / (hi - lo)).toFixed(2);
	let d = `M${x(points[0][0])} ${y(points[0][1])}`;
	for (let i = 1; i < points.length; i++) d += `H${x(points[i][0])}V${y(points[i][1])}`;
	return d + `H${x(now)}`;
}

// what the detail panel and the hover title say, as [label, value] rows
export function powerRows(p) {
	const rows = [['Wall', `${fmtW(p.w)}${p.w == null && p.state ? ` (${p.state})` : ''}`]];
	const chips = p.cpuW != null || p.gpuW != null, rest = (w) => Math.max(0, w - (p.cpuW || 0) - (p.gpuW || 0));
	// a host sub-meter inside the main one (a plug between a UPS and this host): split the main reading, never add to it
	const hw = p.host?.w ?? null;
	if (p.host) rows.push(['This host', `${fmtW(hw)}${hw == null && p.host.state ? ` (${p.host.state})` : p.host.stale ? ' (stale)' : ''}`]);
	if (p.cpuW != null) rows.push(['CPU package', `≈ ${fmtW(p.cpuW)}`]);
	if (p.gpuW != null) rows.push(['GPU card', `≈ ${fmtW(p.gpuW)}`]);
	if (p.host && !p.host.stale) { // a stale host value would quietly skew both splits
		if (hw != null && chips) rows.push(['Rest of the host', `≈ ${fmtW(rest(hw))}`]);
		if (hw != null && p.w != null) rows.push(['Everything else', `≈ ${fmtW(Math.max(0, p.w - hw))}`]);
	} else if (p.w != null && chips) rows.push(['Everything else', `≈ ${fmtW(rest(p.w))}`]);
	if (p.avg24 != null) {
		const kwh = (p.avg24 * 24) / 1000, span = p.span >= 1380 ? '24 h' : p.span >= 90 ? `${Math.round(p.span / 60)} h` : `${p.span} min`;
		rows.push([`Average (${span})`, `${fmtW(p.avg24)} · ${kwh.toFixed(1)} kWh/day`]);
		if (p.rate) rows.push(['Cost', `≈ ${money(kwh * p.rate)}/day · ${money(kwh * p.rate * 30)}/month`]);
	}
	return rows;
}
const titleOf = (p) => `${powerRows(p).map(([k, v]) => `${k} ${v}`).join(' · ')} · ${p.name || p.entity}, reported ${fmtAge(p.age)}${p.stale ? ' (stale)' : ''}`;

export function initWallPower({ box, openSettings }) {
	let open = false, last = null, el = null; // el: the one cell, patched in place on every repaint so focus, hover and a tap in progress survive
	const detail = h('div', { class: 'udetail pwdetail', role: 'dialog', 'aria-label': 'Wall power' });
	const setOpen = (on) => { open = on && Boolean(last); box.classList.toggle('pwopen', open); box.querySelector('.pw')?.setAttribute('aria-expanded', String(open)); if (open) paintDetail(); };
	function paintDetail() {
		const p = last; if (!p) return;
		detail.replaceChildren(
			h('div', { class: 'uacct' }, p.covers ? `Wall power · ${p.covers}` : 'Wall power'),
			...powerRows(p).map(([k, v]) => h('div', { class: 'pwrow' }, h('span', null, k), h('span', null, v))),
			h('div', { class: 'ureset' }, `${p.name ? `${p.name} · ` : ''}${p.entity} · reported ${fmtAge(p.age)}${p.stale ? ' · stale' : ''}${p.error ? ` · ${p.error}` : ''}`),
			p.host ? h('div', { class: 'ureset' }, `This host: ${p.host.name ? `${p.host.name} · ` : ''}${p.host.entity} · reported ${fmtAge(p.host.age)}${p.host.stale ? ' · stale' : ''}${p.host.error ? ` · ${p.host.error}` : ''}`) : null,
			p.cpuW != null || p.gpuW != null ? h('div', { class: 'ureset' }, p.host ? `CPU and GPU are the chips’ own counters; the rest of the host is its board, drives, fans and power-supply losses; everything else is what else the wall meter powers${p.covers ? ` (${p.covers})` : ''}.` : 'CPU and GPU are the chips’ own counters (whole host); the rest is the board, drives, fans and power-supply losses.') : null,
			h('span', { class: 'usettings', role: 'link', tabindex: '0', 'data-pw': 'price' }, p.rate ? `Price $${p.rate}/kWh · change` : 'Set electricity price'));
	}
	// clicks inside the power cell or its panel stay here (the bar itself is a link to hostmon)
	box.addEventListener('click', (e) => {
		const cell = e.target.closest('.pw'), inDetail = e.target.closest('.pwdetail');
		if (!cell && !inDetail) return;
		e.preventDefault();
		if (inDetail) { if (e.target.closest('[data-pw="price"]')) { setOpen(false); openSettings('power'); } return; }
		setOpen(!open);
	});
	// a middle click on the cell or panel would open the link's hostmon tab
	box.addEventListener('auxclick', (e) => { if (e.target.closest('.pw, .pwdetail')) e.preventDefault(); });
	box.addEventListener('keydown', (e) => {
		if ((e.key === 'Enter' || e.key === ' ') && e.target.closest('.pw, [data-pw="price"]')) { e.preventDefault(); e.target.click(); }
	});
	document.addEventListener('click', (e) => { if (open && !e.target.closest?.('#hostbar')) setOpen(false); });
	// Esc closes the panel and nothing else (on a phone it would also close the drawer): caught first, stopped there
	document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false); } }, true);
	return {
		// the meter cell for /api/host's `power`, or null (nothing drawn) when there is none
		cell(p) {
			last = p || null;
			if (!p) { if (open) setOpen(false); return null; }
			SEEN = true;
			const path = sparkPath(p.spark, p.at + p.age * 1000); // the server's clock: points, report time and age all come from it
			if (!el) el = h('div', { class: 'hm pw', role: 'button', tabindex: '0', 'aria-haspopup': 'dialog' },
				h('div', { class: 'utext' }, h('span', null, 'Wall'), h('span', null, '')),
				svg('svg', { class: 'pwspark', viewBox: '0 0 100 6', preserveAspectRatio: 'none', 'aria-hidden': 'true' }, svg('path', { d: '' })));
			el.className = 'hm pw' + (p.stale ? ' stale' : '') + (p.w == null ? ' none' : '');
			el.title = titleOf(p); el.setAttribute('aria-expanded', String(open)); el.setAttribute('aria-label', `Wall power ${fmtW(p.w)}${p.stale ? ', stale' : ''}`);
			el.querySelector('.utext span:last-child').textContent = fmtW(p.w);
			el.querySelector('.pwspark path').setAttribute('d', path);
			return el;
		},
		seen: () => SEEN,
		// after the cells are drawn: one column per cell, two to four (the GPU meter needs hostmon; without it the stylesheet's three left an
		// empty third column, 2026-12-17); the panel kept as the bar's last child
		after() {
			box.style.gridTemplateColumns = `repeat(${box.querySelectorAll(':scope > .hm').length || 3}, 1fr)`;
			if (last) { if (detail.parentNode !== box) box.append(detail); if (open) paintDetail(); }
			else detail.remove();
		},
	};
}

// App Settings → electricity price (prefs powerRate, every browser): settings.js shows it once a wall-power reading has been drawn (seen())
export function powerRatePref({ prefs, TAB, again }) {
	const inp = h('input', { class: 'field maxw-9em', type: 'number', min: '0', max: '10', step: '0.01', inputmode: 'decimal', value: prefs.powerRate ? String(prefs.powerRate) : '', placeholder: 'e.g. 0.40', 'aria-label': 'Electricity price per kWh' });
	const save = () => {
		const n = inp.value.trim() === '' ? 0 : Number(inp.value);
		if (!Number.isFinite(n) || n < 0 || n > 10) return toast('A price from 0 to 10 per kWh.');
		if (n === (prefs.powerRate || 0)) return;
		api('PUT', '/api/prefs', { powerRate: n, tab: TAB }).then(() => { toast(n ? `Electricity price $${n}/kWh.` : 'Electricity price cleared.'); again(); }, fail);
	};
	inp.addEventListener('change', save);
	inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } });
	return [h('h3', null, 'Electricity price (all browsers)'), h('div', { class: 'row gap-2 ai-c' }, h('span', null, '$'), inp, h('span', { class: 'sub' }, 'per kWh')),
		h('div', { class: 'sub' }, 'The wall-power meter at the foot of the sidebar uses it for the cost per day. Empty = no cost shown.')];
}
