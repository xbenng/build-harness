// The pace tick on the plan usage bars (Ben, 2026-12-10, task board: "mousing over the usage bars should show a small tick where the %
// should be: the elapsed time now from last reset to interval between last reset and next reset"). Hover a usage bar (the sidebar's week
// line, the rows of its panel, Settings → Usage), focus it, long-press the sidebar line or tap a row on a phone: a 2 px tick marks how much
// of the window has gone, and a tooltip says used %, elapsed %, since / until reset, ahead / under pace and a straight-line estimate at reset.
// Claude Code's usage call sends only the NEXT reset of each window, so the last one is resetsAt - windowMs (5 h for the session, 7 days
// for the week rows: lib/chat.mjs usage()), in absolute time: a week that crosses a daylight-saving change is still 168 hours, only the
// local clock times printed for its ends move. Loaded when the bars are first drawn (js/settings.js paintUsage, ~1.5 s after boot, not
// in the boot path), because every bar's fill is coloured by its pace (heat() below; Ben, 2026-12-11: "make it so that the color correlates
// with how much beyond the pace tick we are").
// The math and words above the DOM part are pure (no DOM, no clock of their own): test/usage-pace.test.mjs loads them as they are.

export const H = 3600_000, DAY = 24 * H;
export const SESSION_MS = 5 * H, WEEK_MS = 7 * DAY;
const ON_PACE = 2;        // within this many points of the elapsed share counts as on pace
const EARLY = 0.02;       // under 2 % of the window gone: too early for a straight-line estimate
export const clamp = (x, lo = 0, hi = 100) => Math.min(hi, Math.max(lo, x));

// the window length of a row: the server's windowMs, else from its label (an answer from before windowMs was sent)
export function windowOf(row) {
	if (row?.windowMs > 0) return row.windowMs;
	const l = String(row?.label || '');
	return /session|5.?h/i.test(l) ? SESSION_MS : /week|7.?d/i.test(l) ? WEEK_MS : 0;
}

/* Where the window stands at `now` (ms). Returns null when there is nothing to place (no reset time, no window length).
   A reset already passed (the page has been open across it) rolls the window forward by whole windows: `rolled` says so, and
   used % is then unknown until the next answer (the caller asks for one). */
export function pace({ percent, resetsAt, windowMs, label } = {}, now = Date.now()) {
	const win = windowOf({ windowMs, label }), reset0 = Number(resetsAt);
	if (!win || !Number.isFinite(reset0) || reset0 <= 0 || !Number.isFinite(now)) return null;
	let reset = reset0, rolled = 0;
	if (now >= reset) { rolled = Math.floor((now - reset) / win) + 1; reset += rolled * win; }
	const start = reset - win;
	const frac = clamp((now - start) / win, 0, 1);
	const elapsed = frac * 100;
	const used = rolled ? null : clamp(Number(percent) || 0);
	const out = { start, reset, windowMs: win, now, elapsed, used, rolled: rolled > 0, sinceMs: Math.max(0, now - start), untilMs: Math.max(0, reset - now) };
	if (used == null) return { ...out, diff: null, verdict: 'unknown', projected: null, hitAt: null };
	const diff = Math.round(used - elapsed);
	// straight-line estimate: used so far / share of the window gone; null while the window is too young to say
	const projected = frac < EARLY ? null : used / frac;
	// "On pace" only while the line stays under the limit: 17 % used at 15 % gone heads for 113 %, so that is "ahead by 2", never "on pace" above a limit warning
	const verdict = Math.abs(diff) <= ON_PACE && !(projected > 100 && used > elapsed) ? 'on' : used > elapsed ? 'ahead' : 'under'; // raw, not rounded: 16 % at 15.6 % gone is ahead
	// when the line crosses 100 %, if before the reset
	const hitAt = projected != null && projected >= 100 && used > 0 ? Math.round(start + (100 / used) * (now - start)) : null;
	return { ...out, diff, verdict, reached: used >= 100, projected: projected == null ? null : Math.round(projected), hitAt: hitAt != null && hitAt > now && hitAt < reset ? hitAt : null }; // exactly on the line: "about 100 % at reset", not a limit time
}

/* How hot a bar is: the gap between used % and the share of the window gone, in points, coloured on a continuous scale
   (Ben 2026-12-11; his example scale): up to +5 calm (the bar's own neutral fill), +5 to +15 blends to amber, +15 to +30 to orange,
   +30 to +40 to red, red beyond. Early in a window one burst is a big share of little time, so the gap counts for less: 50 % at the
   window's start, rising to 100 % at its halfway point (30 % used on day one of seven is +16 pts, counted +10: amber, not orange).
   At or over the limit: red. Unknown (no reset time, or a reset just passed): neutral. Colours are role tokens mixed in CSS, so both
   themes follow; the part of the fill past the pace point is dashed when the bar is not calm (a cue that is not colour). */
export const HEAT = { calm: 5, amber: 15, orange: 30, red: 40 };
const ORANGE = 'color-mix(in oklab, var(--warn), var(--bad))';
const mix = (a, b, t) => `color-mix(in oklab, ${b} ${Math.round(clamp(t, 0, 1) * 100)}%, ${a})`;
// the band a (weighted) gap falls in
export const bandOf = (h) => (h <= HEAT.calm ? 'calm' : h <= HEAT.amber ? 'amber' : h <= HEAT.orange ? 'orange' : 'red');
export function heat(p) {
	if (!p || p.used == null) return { level: 'neutral', gap: null, weight: 1, h: null, color: null, over: null };
	const gap = p.used - p.elapsed, weight = 0.5 + 0.5 * Math.min(1, p.elapsed / 50);
	const h = p.reached ? Infinity : gap * weight, { calm, amber, orange, red } = HEAT;
	const level = bandOf(h);
	const color = h <= calm ? null : h <= amber ? mix('var(--muted)', 'var(--warn)', (h - calm) / (amber - calm))
		: h <= orange ? mix('var(--warn)', ORANGE, (h - amber) / (orange - amber)) : h < red ? mix(ORANGE, 'var(--bad)', (h - orange) / (red - orange)) : 'var(--bad)';
	// the dashed stretch: from the pace point to the end of the fill, as % of the bar
	const over = level === 'calm' ? null : { left: +p.elapsed.toFixed(2), width: +Math.max(0, Math.min(100, p.used) - p.elapsed).toFixed(2) };
	return { level, gap, weight, h, color, over };
}
// where a row's tick goes: the share of its window gone, or null (no reset time or window: no tick)
export const tickOf = (row, now = Date.now()) => { const p = pace(row, now); return p ? +p.elapsed.toFixed(2) : null; };
// a row's heat from its numbers (what js/settings.js draws with)
export const heatOf = (row, now = Date.now()) => heat(pace(row, now));
/* Which limit the sidebar's one line per profile shows (Ben, 2026-12-15: "the usage pace tick should bring the limit beyond pace most
   to focus on the main page"): the row furthest beyond its pace (highest weighted gap, a reached limit first) once it is past calm;
   while every row is calm or unknown, the week across all models as before. A tie keeps the week. Only the overall limits compete (the
   5 h session and the week across all models); a model's own week (Fable today) never takes the line (Ben, same day: "not including fable",
   "should be overall limit. there's only a fable specific meter that needs excluding": a Fable cap only moves chats to Opus,
   docs/features/spares-and-usage-limits.md); it still shows and colours in the panel and Settings. */
const NOT_FOCUS = /week \((?!all models)/i;
export function focusRow(rows = [], now = Date.now()) {
	const week = rows.find((r) => /all models/i.test(r.label)) || rows.find((r) => !NOT_FOCUS.test(r.label || '')) || rows[0] || null;
	let best = null, bestH = -Infinity;
	for (const r of rows) {
		if (NOT_FOCUS.test(r.label || '')) continue;
		const ht = heatOf(r, now); if (ht.level === 'calm' || ht.level === 'neutral') continue;
		if (ht.h > bestH || (ht.h === bestH && r === week)) { best = r; bestH = ht.h; }
	}
	return best || week;
}
// the line's short name: "Week" (all models), "Session", "Fable week"
export function lineLabel(label = '') {
	const model = /week \((.+)\)/i.exec(label)?.[1];
	return /all models/i.test(label) ? 'Week' : /session/i.test(label) ? 'Session' : model ? `${model} week` : label.replace(/^Current /, '');
}
// a row's text colour for a heat level: null = not known (the caller keeps its own rule)
export const textLevel = (level) => (level === 'neutral' ? null : level === 'red' ? 'bad' : level === 'orange' ? 'warn' : '');
const sgn = (n) => `${n > 0 ? '+' : n < 0 ? '−' : '±'}${Math.abs(n)} ${Math.abs(n) === 1 ? 'pt' : 'pts'}`;

// "3d 4h", "4h 12m", "35m", "under a minute"
export function dur(ms) {
	const m = Math.floor(Math.max(0, ms) / 60_000);
	if (m < 1) return 'under a minute';
	const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60;
	return d ? `${d}d${h ? ` ${h}h` : ''}` : h ? `${h}h${mm ? ` ${mm}m` : ''}` : `${mm}m`;
}

// a clock time in the viewer's zone (tz for tests): "today 3:00 PM", else "Thu Dec 11, 3:00 PM"
export function when(ts, now = Date.now(), { locale, tz } = {}) {
	const o = tz ? { timeZone: tz } : {}; ts = Math.round(ts / 60_000) * 60_000; const d = new Date(ts); // to the nearest minute: a reset at 12:59:59.6 reads 1:00 PM
	const day = (x) => new Date(x).toLocaleDateString('en-CA', o); // YYYY-MM-DD in that zone
	const t = d.toLocaleTimeString(locale, { ...o, hour: 'numeric', minute: '2-digit' });
	if (day(ts) === day(now)) return `today ${t}`;
	return `${d.toLocaleDateString(locale, { ...o, weekday: 'short', month: 'short', day: 'numeric' })}, ${t}`;
}

// the tooltip's lines: [{ text, cls? }]
export function tipLines(p, row = {}, opts = {}) {
	const name = String(row.label || '').replace(/^Current /, '').replace(/^session$/, 'Session').replace(/^week/, 'Week');
	const head = { text: row.account ? `${name} · ${row.account}` : name, cls: 'uph' };
	if (!p) return [head, { text: `Used ${clamp(Number(row.percent) || 0)}%` }, { text: 'No reset time known, so no pace mark.', cls: 'upm' }];
	const lines = [head, { text: p.used == null ? `${Math.round(p.elapsed)}% of the window gone` : `Used ${Math.round(p.used)}% · ${Math.round(p.elapsed)}% of the window gone` }];
	if (p.verdict === 'unknown') lines.push({ text: 'The window just reset; checking the new figure…', cls: 'upm' });
	const ht = heat(p), band = ht.level === 'amber' || ht.level === 'orange' || ht.level === 'red' ? ` · ${ht.level}` : ''; // the band in words: a cue that is not colour
	if (p.verdict !== 'unknown') lines.push({ text: (p.verdict === 'on' ? (p.diff ? `On pace (${sgn(p.diff)})` : 'On pace') : p.verdict === 'ahead' ? p.diff < 1 ? 'Slightly ahead of pace' : `Ahead of pace by ${p.diff} ${p.diff === 1 ? 'pt' : 'pts'}` : `Under pace by ${-p.diff} ${p.diff === -1 ? 'pt' : 'pts'}`) + band, cls: `upv ${p.verdict} h-${ht.level}` });
	// the early weighting, only when it changed the band (else it is noise)
	if (ht.weight < 1 && !p.reached && bandOf(ht.gap) !== ht.level) lines.push({ text: `Early in the window: the bar's colour counts this gap at ${Math.round(ht.weight * 100)}%.`, cls: 'upm' });
	lines.push({ text: `Since reset ${dur(p.sinceMs)} (${when(p.start, p.now, opts)})`, cls: 'upm' });
	lines.push({ text: `Resets in ${dur(p.untilMs)} (${when(p.reset, p.now, opts)})`, cls: 'upm' });
	if (p.reached) lines.push({ text: `Limit reached; it frees up at the reset.`, cls: 'upe over reached' });
	else if (p.used != null) lines.push({ text: p.projected == null ? 'Too early in the window to estimate.'
		: p.hitAt != null ? `Estimate: at this rate the limit is reached ${when(p.hitAt, p.now, opts)}.`
			: `Estimate: about ${p.projected}% at reset at this rate.`, cls: 'upe' + (p.projected >= 100 ? ' over' : '') });
	return lines;
}

/* ----- the page part: a tick on every bar (Ben, 2026-12-23: "why no dashes on usage??"; until then only the bar being looked at had
   one), drawn with the bars by js/settings.js and kept in place on the minute; the bar being looked at gets .paced (a taller tick, the
   touch target) and the one tooltip ----- */
const TICK_MS = 15_000;     // refresh while shown: the minutes move, a reset may pass
const HOVER_TIP_MS = 500;   // design guide: tooltips after 500 ms hover; focus and touch at once; neighbours hand off at once
const LONG_MS = 450;        // long-press on the sidebar line
const RECOLOUR_MS = 60_000; // every bar's pace colour, between the redraws
const ROW = '[data-pace]';

export function initUsagePace({ refresh } = {}) {
	let cur = null;           // { row, key, how: 'hover' | 'focus' | 'touch' }
	let tip = null, tickTimer = 0, hoverTimer = 0, leaveTimer = 0, refreshed = 0;
	const tipEl = () => tip ||= Object.assign(document.body.appendChild(document.createElement('div')), { id: 'upace-tip', className: 'upace-tip', role: 'tooltip', hidden: true });
	const rowData = (r) => ({ label: r.dataset.label, percent: Number(r.dataset.pct), resetsAt: Number(r.dataset.reset) || null, windowMs: Number(r.dataset.win) || 0, account: r.dataset.acct || '' });
	const barOf = (r) => r.querySelector('.upace');

	// put a bar's tick where the time is (active: the bar being looked at)
	function place(r, p, active = true) {
		const w = barOf(r); if (!w) return;
		let t = w.querySelector('.ptick');
		if (!p) { t?.remove(); w.classList.remove('paced'); return; }
		if (!t) { t = document.createElement('span'); t.className = 'ptick'; t.setAttribute('aria-hidden', 'true'); w.append(t); }
		t.style.left = `${p.elapsed.toFixed(2)}%`;
		if (active) w.classList.add('paced');
	}
	// recolour a drawn bar (the 15 s repaint while shown; the first drawing is js/settings.js's)
	function paintHeat(r, ht) {
		const w = barOf(r), fill = w?.querySelector(':scope > * > i'); if (!fill) return;
		fill.classList.toggle('heat', Boolean(ht.color)); fill.style.setProperty('--heat', ht.color || '');
		for (const c of [...w.classList]) if (c.startsWith('heat-')) w.classList.remove(c);
		w.classList.add(`heat-${ht.level}`);
		const tx = textLevel(ht.level); if (tx != null) { r.classList.remove('warn', 'bad'); r.classList.toggle('ht-warn', tx === 'warn'); r.classList.toggle('ht-bad', tx === 'bad'); } // a row drawn before the module arrived had the old level classes
		let o = w.querySelector('.pover');
		if (!ht.over) { o?.remove(); return; }
		if (!o) { o = document.createElement('b'); o.className = 'pover'; o.setAttribute('aria-hidden', 'true'); fill.after(o); }
		o.style.left = `${ht.over.left}%`; o.style.width = `${ht.over.width}%`;
	}
	function paint(showTip) {
		if (!cur) return;
		if (!cur.row.isConnected) { // the list was redrawn under us; a sidebar line may now show another limit (focusRow): same profile, same place
			const [acct, place] = cur.key.split('|');
			const again = document.querySelector(`${ROW}[data-key="${CSS.escape(cur.key)}"]`) || (place === 'line' ? document.querySelector(`${ROW}[data-key^="${CSS.escape(`${acct}|line|`)}"]`) : null); // a panel row that went away is not swapped for another limit
			if (!again) return hide(); cur.row = again; cur.key = again.dataset.key;
		}
		const row = rowData(cur.row), p = pace(row);
		if (p?.rolled && refresh && Date.now() - refreshed > 60_000) { refreshed = Date.now(); refresh(); } // a reset passed while open: ask again
		place(cur.row, p); paintHeat(cur.row, heat(p));
		const el = tipEl();
		el.replaceChildren(...tipLines(p, row).map((l) => Object.assign(document.createElement('div'), { className: l.cls || '', textContent: l.text })));
		cur.row.setAttribute('aria-describedby', 'upace-tip');
		if (cur.how === 'focus' && document.activeElement?.id === 'usage') (cur.host = document.activeElement).setAttribute('aria-describedby', 'upace-tip'); // the focused button is what a screen reader announces
		if (showTip || !el.hidden) { el.hidden = false; position(); }
	}
	function position() {
		if (!cur || !tip || tip.hidden) return;
		// across from the tick, clear of the whole row (its label and numbers stay readable); below it when there is no room above
		const b = (barOf(cur.row) || cur.row).getBoundingClientRect(), rr = cur.row.getBoundingClientRect(), x = b.left + b.width * ((pace(rowData(cur.row))?.elapsed ?? 50) / 100);
		const w = tip.offsetWidth, ht = tip.offsetHeight, vw = innerWidth, gap = 8;
		tip.style.left = `${Math.round(Math.min(vw - w - 8, Math.max(8, x - w / 2)))}px`;
		const above = rr.top - ht - gap >= 8;
		tip.style.top = `${Math.round(above ? rr.top - ht - gap : rr.bottom + gap)}px`;
		tip.dataset.side = above ? 'above' : 'below';
	}
	function show(row, how, tipNow) {
		clearTimeout(leaveTimer); clearTimeout(hoverTimer);
		const handOff = tip && !tip.hidden; // moving between bars with a tooltip up: no wait
		if (cur && cur.row !== row) clear(cur.row);
		cur = { row, key: row.dataset.key, how };
		paint(tipNow || handOff);
		if (!tipNow && !handOff) hoverTimer = setTimeout(() => cur?.row === row && paint(true), HOVER_TIP_MS);
		clearInterval(tickTimer); tickTimer = setInterval(() => paint(false), TICK_MS);
	}
	function clear(r) { const w = barOf(r); w?.classList.remove('paced'); /* the tick stays: every bar has one */ r.removeAttribute('aria-describedby'); if (cur?.host) { cur.host.removeAttribute('aria-describedby'); cur.host = null; } }
	function hide() {
		clearTimeout(hoverTimer); clearTimeout(leaveTimer); clearInterval(tickTimer);
		if (cur) clear(cur.row);
		cur = null; if (tip) tip.hidden = true;
	}
	const rowAt = (t) => (t?.nodeType === 1 ? t : t?.parentElement)?.closest?.(ROW);

	// mouse and trackpad: hover
	document.addEventListener('pointerover', (e) => { if (e.pointerType !== 'mouse') return; const r = rowAt(e.target); if (r && cur?.row !== r) show(r, 'hover', false); else if (r) clearTimeout(leaveTimer); });
	document.addEventListener('pointerout', (e) => { if (e.pointerType !== 'mouse' || cur?.how !== 'hover') return; const r = rowAt(e.target); if (r && !r.contains(e.relatedTarget)) leaveTimer = setTimeout(hide, 120); });
	// keyboard: a focused row (Settings rows), or the sidebar's usage button: its first line, ↑ ↓ through its lines and the open panel's rows
	const focusRows = (btn) => [...btn.querySelectorAll(ROW)].filter((r) => r.offsetParent);
	document.addEventListener('focusin', (e) => {
		if (!e.target.matches?.(':focus-visible')) return;
		const r = e.target.matches(ROW) ? e.target : e.target.id === 'usage' ? focusRows(e.target)[0] : null;
		if (r) show(r, 'focus', true);
	});
	document.addEventListener('focusout', (e) => { if (cur?.how === 'focus' && (e.target === cur.row || e.target.contains(cur.row))) hide(); });
	document.addEventListener('keydown', (e) => {
		if (e.key === 'Escape' && cur) { hide(); return; }
		if (!cur || cur.how !== 'focus' || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
		const btn = e.target.id === 'usage' ? e.target : null; if (!btn) return;
		const rows = focusRows(btn), i = rows.indexOf(cur.row), j = i + (e.key === 'ArrowDown' ? 1 : -1);
		if (rows[j]) { e.preventDefault(); show(rows[j], 'focus', true); }
	});
	// touch: long-press the sidebar line (a tap there opens the panel, as before); tap a row in the panel or in Settings; tap the tick to hide its tooltip
	let press = null, swallowUntil = 0, lastType = 'mouse';
	document.addEventListener('pointerdown', (e) => {
		lastType = e.pointerType || 'mouse'; swallowUntil = 0;
		if (lastType === 'mouse') return;
		const r = rowAt(e.target); if (!r) { if (cur && !e.target.closest?.('#upace-tip')) hide(); return; }
		press = { r, x: e.clientX, y: e.clientY, t: setTimeout(() => { press = null; swallowUntil = Infinity; show(r, 'touch', true); navigator.vibrate?.(8); }, LONG_MS) };
	});
	const endPress = () => { if (press) { clearTimeout(press.t); press = null; } };
	document.addEventListener('pointermove', (e) => { if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 10) endPress(); });
	document.addEventListener('pointerup', () => { endPress(); if (swallowUntil === Infinity) swallowUntil = Date.now() + 600; }); // the click a long-press may still send
	document.addEventListener('pointercancel', () => { endPress(); if (swallowUntil === Infinity) swallowUntil = 0; });
	document.addEventListener('contextmenu', (e) => { if (lastType !== 'mouse' && rowAt(e.target)) e.preventDefault(); });
	document.addEventListener('click', (e) => {
		if (Date.now() < swallowUntil) { swallowUntil = 0; e.preventDefault(); e.stopPropagation(); return; } // the long-press did its thing: no panel toggle
		if (lastType === 'mouse') return;
		const r = rowAt(e.target); if (!r || r.matches('.uline')) return; // the sidebar line's tap keeps opening the panel
		if (e.target.closest?.('.ptick') && cur?.row === r && tip) { tip.hidden = !tip.hidden; position(); return; }
		if (cur?.row === r) hide(); else show(r, 'touch', true);
	}, true);
	// every drawn bar follows the clock between the 10-minute redraws (a 5 h window moves 0.3 pts a minute)
	setInterval(() => { if (document.visibilityState === 'visible') for (const r of document.querySelectorAll(ROW)) if (r !== cur?.row) { const p = pace(rowData(r)); place(r, p, false); paintHeat(r, heat(p)); if (p?.rolled && refresh && Date.now() - refreshed > 60_000) { refreshed = Date.now(); refresh(); } } }, RECOLOUR_MS); /* a reset passed: fresh numbers for every bar */
	addEventListener('resize', position);
	document.addEventListener('scroll', (e) => { if (!cur || !(e.target === document || e.target.contains?.(cur.row))) return; if (cur.how === 'touch' || cur.how === 'focus') position(); else hide(); }, { capture: true, passive: true }); // only scrolls that move the bar (not the transcript)
	document.addEventListener('usagepaint', () => cur && paint(false)); // js/settings.js redrew the rows: put the tick back on the new one
	document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') hide(); });
	return { show, hide, paint };
}
