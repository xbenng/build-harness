/* The context card (Ben, 2026-12-14: "mousing over the ring and model should disclose a floating card overviewing context"): a floating
   card over the chat header's model and context ring (#sub .s2) and the phone's model chip (#mchip): the model, how full the context is
   against the chat's auto-compact point, where that point comes from, a pause, the last compaction, and what fills the context.
   Mouse: after 500 ms hover (design guide: tooltips), gone 150 ms after leaving. Keyboard: the focused title button shows it at once.
   Touch: a long press shows it (its click does not then open the settings sheet); the next touch anywhere hides it.
   Loaded on first use by js/session.js (initSession wires the listeners); nothing runs at load. cardParts() is pure (test/compaction-stub.mjs). */
import { ctxGauge, ctxTok, ctxFor, CTX_COLOR } from '/js/activity.js';

const at = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const nm = (v) => (v === 'off' ? 'Off' : v === 'auto' ? 'Auto (~967k)' : typeof v === 'number' ? ctxTok(v) : '');

/* What the card says, from the chat's status: { head, sub, gauge, lines: [{ text, cls }], cats: [{ name, tokens, pct, color }], hint }. */
export function cardParts(st, { model = '', mode = '', dflt = false, touch = false } = {}) {
	const c = ctxFor(st?.context, st?.compact), g = ctxGauge(c), comp = st?.compact || {};
	const sub = [dflt ? 'the default model setting' : null, mode, st?.payer ? `paid by the ${st.payerKind === 'api' ? 'API key' : 'spare login'} "${st.payer}"` : null].filter(Boolean).join(' · ');
	const lines = [];
	if (!g) lines.push({ text: 'Context shows after the first reply.', cls: 'cm' });
	else {
		lines.push({ text: g.words, cls: 'cw' });
		const togo = g.point ? Math.max(0, g.point - c.used) : null;
		lines.push({ text: [`Window ${ctxTok(c.max || 0)}`, togo != null ? (togo ? `${ctxTok(togo)} to go before it compacts` : 'compacts at the next request') : null].filter(Boolean).join(' · '), cls: 'cm' });
	}
	if (comp.value != null) lines.push({ text: `Auto-compact at ${nm(comp.value)} · ${comp.source === 'chat' ? "this chat's own" : 'the default'}`, cls: '' });
	if (comp.pending && comp.running != null) lines.push({ text: `Running at ${nm(comp.running)} now; ${nm(comp.value)} from the next message`, cls: 'cp' });
	if (comp.pausedUntil > Date.now()) lines.push({ text: `Automatic compaction paused until ${at(comp.pausedUntil)} (it compacted moments ago)`, cls: 'cp' });
	if (comp.last?.pre) lines.push({ text: `Last compacted ${at(comp.last.at)}: ${ctxTok(comp.last.pre)}${comp.last.post ? ` → ${ctxTok(comp.last.post)}` : ''} (${comp.last.trigger === 'manual' ? 'by hand' : comp.last.trigger === 'idle' ? 'while idle' : 'automatic'})`, cls: 'cm' });
	const max = c?.max || 0;
	const cats = max ? (c.categories || []).filter((x) => x.kind !== 'free' && x.kind !== 'deferred' && x.tokens > 0).sort((a, b) => b.tokens - a.tokens).slice(0, 6)
		.map((x) => ({ name: x.name, tokens: x.tokens, pct: (100 * x.tokens) / max, color: CTX_COLOR[x.id] || 'var(--muted)' })) : [];
	return { head: model, sub, gauge: g, lines, cats, hint: touch ? 'Tap the model for chat settings' : 'Click for model and context settings' };
}

let card = null, anchorFn = null, anchor = null, how = null, last = null, leaveT = 0, keys = null;
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

function paint() {
	const p = cardParts(last.st, { model: last.model, mode: last.mode, dflt: last.dflt, touch: how === 'touch' });
	const kids = [el('div', 'cch', p.head)];
	if (p.sub) kids.push(el('div', 'ccm', p.sub));
	if (p.gauge) {
		const bar = el('div', 'ccbar'), fill = el('i');
		fill.style.width = `${Math.min(100, p.gauge.pct)}%`; if (p.gauge.color) fill.style.background = p.gauge.color;
		bar.append(fill); bar.setAttribute('aria-hidden', 'true'); kids.push(bar);
	}
	for (const l of p.lines) kids.push(el('div', l.cls ? `ccl ${l.cls}` : 'ccl', l.text));
	if (p.cats.length) {
		const list = el('div', 'cccats');
		for (const x of p.cats) { const r = el('div', 'ccrow'), sw = el('span', 'ccsw'); sw.style.background = x.color; r.append(sw, el('span', 'ccn', x.name), el('span', 'cct', `${ctxTok(x.tokens)} · ${x.pct.toFixed(x.pct < 10 ? 1 : 0)}%`)); list.append(r); }
		kids.push(list);
	}
	kids.push(el('div', 'cchint', p.hint));
	card.replaceChildren(...kids);
}
function place() {
	if (!card || card.hidden) return;
	const a = anchorFn?.(); if (a !== anchor) { anchor?.removeAttribute('aria-describedby'); anchor = a; anchor?.setAttribute('aria-describedby', 'ctx-card'); } // the header is rebuilt with each status
	if (!anchor?.isConnected) return hideCard();
	const r = anchor.getBoundingClientRect(), w = card.offsetWidth, ht = card.offsetHeight, gap = 8, vw = innerWidth, vh = innerHeight;
	card.style.left = `${Math.round(Math.min(vw - w - 8, Math.max(8, r.left + r.width / 2 - w / 2)))}px`;
	const below = r.bottom + gap + ht <= vh - 8 || r.top - gap - ht < 8; // the header: below it; the phone's chip in the message box: above
	card.style.top = `${Math.round(below ? r.bottom + gap : r.top - gap - ht)}px`;
	card.dataset.side = below ? 'below' : 'above';
}

/* Show the card for a chat's status (how: 'hover' | 'focus' | 'touch'); getAnchor() finds the element it sits at (found again at each
   placing, as the header is rebuilt); info: { st, model, mode, dflt }. Esc hides it, and so does the title button losing the focus. */
export function showCard(getAnchor, info, how0) {
	clearTimeout(leaveT);
	card ||= Object.assign(document.body.appendChild(el('div', 'ctxcard')), { id: 'ctx-card', hidden: true });
	card.setAttribute('role', 'tooltip');
	anchorFn = getAnchor; how = how0; last = info;
	paint(); card.hidden = false; place();
	if (!keys) { keys = new AbortController(); document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideCard(); }, { signal: keys.signal }); document.addEventListener('focusout', (e) => { if (how === 'focus' && e.target.id === 'titlebox') hideCard(); }, { signal: keys.signal }); }
}
// a status arrived while it shows: the same card, new numbers
export function refreshCard(info) { if (!card || card.hidden) return; last = { ...last, ...info }; paint(); place(); }
export function hideCard(delay = 0) {
	clearTimeout(leaveT);
	const go = () => { if (card) card.hidden = true; anchor?.removeAttribute('aria-describedby'); anchor = null; anchorFn = null; how = null; keys?.abort(); keys = null; };
	if (delay) leaveT = setTimeout(go, delay); else go();
}
export const cardShown = () => Boolean(card && !card.hidden);
export const cardHow = () => how;
