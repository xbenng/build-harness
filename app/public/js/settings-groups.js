// App Settings pages, tree and filter (#52, 2026-12-21; before that eight folded groups, Ben's 2026-12-02 design review P2-1).
// Each group is still a <details class="sgroup" data-g> holding .sset sections, so settings.js and the tests see the same shape; what
// changed is how they show. Wide (900px and up, where the sheet is wide): a tree on the left (nav.stree, one button per group) and the
// open group on the right, one page at a time. Narrow (phones): the groups' own summaries are the tree; tapping one opens it as a page,
// its summary turns into "‹ Back to the list", and the other groups hide. Which groups are open is kept in localStorage `settingsOpen`
// (a JSON list; normally one id) and the last single page in `settingsPage`: a wide sheet opens at that page, a narrow one at the list
// (fresh: true), and the sheet's own repaints (fresh: false) keep whatever was open. Opening every group at once (the tests do) shows them
// all in one scroll on either layout. The filter box shows only matching sections across every page (a section's text, or its page's
// title), with each page's title above its matches; the tree narrows to the pages that match. Clearing it brings the open pages back.
// #/settings/<page> opens at that page (app.js routes it; settings.js passes page). Keys in the tree: ↑↓ (Home, End) move to the next page and show it; → or Enter go into the page, and Esc there comes back to the tree.
export function settingsGroups({ h, lsGet, lsSet, getQ, setQ, fresh = true, page, wide = globalThis.matchMedia?.('(min-width: 900px)').matches }) {
	const OK = 'settingsOpen', PK = 'settingsPage', groups = [], FOCUS = 'a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
	const page0 = () => lsGet(PK) || 'chats';
	const saved = () => { try { const v = JSON.parse(lsGet(OK) || 'null'); return Array.isArray(v) ? v : null; } catch { return null; } };
	const sv = saved(); // more than one open (the tests open them all) holds on a fresh open too
	let start = sv?.length > 1 ? sv : fresh ? (wide ? [page0()] : []) : sv ?? (wide ? [page0()] : []);
	if (wide && !start.length) start = [page0()];
	if (page) start = [page]; // #/settings/<page>: that page, on a phone too (an unknown one: the first page, or the list)
	const root = h('div', { id: 'app-settings', class: wide ? 'wide' : 'narrow' });
	const nav = h('nav', { class: 'stree', 'aria-label': 'Settings pages' });
	const pages = h('div', { class: 'spages' });
	const filtering = () => root.classList.contains('filtering');
	const paint = () => {
		root.classList.toggle('paging', groups.some((g) => g.open));
		for (const b of nav.children) { const g = groups.find((x) => x.dataset.g === b.dataset.g); b.classList.toggle('none', Boolean(g?.hidden)); if (!filtering() && g?.open && groups.filter((x) => x.open).length === 1) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); }
	};
	const save = () => { if (filtering()) return paint(); const o = groups.filter((g) => g.open).map((g) => g.dataset.g); lsSet(OK, JSON.stringify(o)); if (o.length === 1) lsSet(PK, o[0]); paint(); };
	const show = (id) => {
		if (filtering()) { getQ() && setQ(''); fq.value = ''; pre = null; root.classList.remove('filtering'); for (const g of groups) { g.hidden = false; for (const s of g.querySelectorAll('.sset')) s.hidden = false; } none.hidden = true; }
		for (const g of groups) g.open = g.dataset.g === id;
		save(); const sh = root.parentElement; if (sh && sh.scrollTop > 0) sh.scrollTop = 0;
	};
	const sec = (id, ...kids) => h('div', { class: 'sset', 'data-s': id }, kids);
	const group = (id, title, _dflt, ...kids) => {
		const sum = h('summary', { onclick: (e) => { e.preventDefault(); if (!wide) show(g.open ? null : id); } }, h('span', { class: 'sgt' }, title), h('span', { class: 'sgback' }, 'Back'));
		const g = h('details', { class: 'sgroup', 'data-g': id, open: start.includes(id) }, sum, h('div', { class: 'sgbody' }, kids));
		g.addEventListener('toggle', save); groups.push(g);
		return g;
	};
	const none = h('div', { class: 'sub sset-none', hidden: true }, 'No setting matches');
	let pre = null; // what was open when the filter started: clearing it brings that back
	const applyFilter = () => {
		const q = getQ().trim().toLowerCase(); let any = false;
		if (q && !pre) pre = groups.filter((g) => g.open).map((g) => g.dataset.g);
		const back = q ? [] : pre ?? (wide ? [page0()] : []); if (!q) pre = null;
		root.classList.toggle('filtering', Boolean(q));
		for (const g of groups) {
			const gm = Boolean(q) && g.querySelector('.sgt').textContent.toLowerCase().includes(q); let n = 0;
			for (const s of g.querySelectorAll('.sset')) { const m = !q || gm || s.textContent.toLowerCase().includes(q); s.hidden = !m; if (m) n++; }
			g.hidden = Boolean(q) && !n; g.open = q ? n > 0 : back.includes(g.dataset.g);
			if (n) any = true;
		}
		none.hidden = !q || any; paint();
	};
	const fq = h('input', { class: 'field', id: 'settings-filter', type: 'text', role: 'searchbox', enterkeyhint: 'search', placeholder: 'Filter settings', 'aria-label': 'Filter settings', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', value: getQ(),
		oninput: (e) => { setQ(e.target.value); applyFilter(); },
		onkeydown: (e) => { if (e.key === 'Escape' && fq.value) { e.preventDefault(); e.stopPropagation(); fq.value = ''; setQ(''); applyFilter(); } } });
	nav.addEventListener('keydown', (e) => {
		const bs = [...nav.children].filter((b) => !b.classList.contains('none')), i = bs.indexOf(document.activeElement); if (i < 0 || e.altKey || e.ctrlKey || e.metaKey) return;
		if (e.key === 'ArrowRight' || e.key === 'Enter') { const g = groups.find((x) => x.dataset.g === bs[i].dataset.g); if (!g.open || groups.some((x) => x.open && x !== g)) show(g.dataset.g); const f = [...g.querySelectorAll(FOCUS)].find((x) => x.getClientRects().length); if (f) { e.preventDefault(); f.focus(); } return; }
		const j = { ArrowDown: Math.min(i + 1, bs.length - 1), ArrowUp: Math.max(i - 1, 0), Home: 0, End: bs.length - 1 }[e.key]; if (j === undefined) return;
		e.preventDefault(); bs[j].focus(); show(bs[j].dataset.g);
	});
	// Esc inside a page (wide) goes back to its tree entry instead of closing the sheet; Esc in the tree closes it as before
	pages.addEventListener('keydown', (e) => { if (!wide || e.key !== 'Escape' || e.defaultPrevented) return; const g = e.target.closest?.('.sgroup'), b = g && nav.querySelector(`.stn[data-g="${g.dataset.g}"]`); if (b) { e.preventDefault(); e.stopPropagation(); b.focus(); } });
	// settings.js hands over the heading, the filter row, the groups and the "no match" line in that order; the groups go in the page column
	const layout = (...kids) => {
		nav.replaceChildren(...groups.map((g) => h('button', { type: 'button', class: 'stn', 'data-g': g.dataset.g, onclick: () => show(g.dataset.g) }, g.querySelector('.sgt').textContent)));
		pages.append(...kids.filter((k) => k === none || groups.includes(k)));
		root.append(...kids.filter((k) => k && k !== none && !groups.includes(k)), h('div', { class: 'sbody' }, nav, pages));
		tidy(); new MutationObserver(tidy).observe(pages, { childList: true, subtree: true }); paint();
	};
	// Kept up as sections fill in or go (several load later): "(this browser)" and the like at the end of a heading becomes a small label
	// beside it; a page left with no section (Machines where no relay is set) leaves the tree; a wide sheet whose page is gone (or was
	// remembered under an older name) shows the first page instead.
	const SCOPE = /\s*\((this browser|all browsers|every profile)\)$/i;
	const tidy = () => {
		for (const t of pages.querySelectorAll('h3:not([data-scoped])')) { t.dataset.scoped = ''; const m = !t.children.length && SCOPE.exec(t.textContent); if (m) { t.textContent = t.textContent.slice(0, m.index); t.append(' ', h('span', { class: 'sscope' }, m[1][0].toUpperCase() + m[1].slice(1).toLowerCase())); } }
		for (const g of groups) { const e = !g.querySelector('.sset'); g.classList.toggle('empty', e); nav.querySelector(`.stn[data-g="${g.dataset.g}"]`)?.classList.toggle('empty', e); }
		if (wide && !filtering() && !groups.some((g) => g.open && !g.classList.contains('empty'))) { const g = groups.find((x) => !x.classList.contains('empty')); if (g) show(g.dataset.g); }
	};
	return { root, sec, group, none, fq, applyFilter, layout, show };
}
