// Finding, installing, updating and removing Claude Code plugins, and their marketplaces, for a profile or a paired machine
// (lib/plugins.mjs, routes/tools.mjs). Opened from Tools & connectors (js/tools-sheet.js) and loaded then; nothing here runs at load.
// ctx: { who: { account } | { machine }, name, openSheet, back }
import { h, api, toast, fail } from '/js/core.js';
import { askConfirm } from '/js/confirm.js';

// one action, with the marketplace's own command shown first when it declares one. true: done (it has said so), false: the person said no
export async function pluginAct(ctx, what) {
	let r = await api('POST', '/api/tools/plugins', { ...ctx.who, ...what });
	if (r.confirm) {
		if (!(await askConfirm({ title: 'Run this command?', body: `To install it, its marketplace runs this on ${ctx.name}:\n\n${r.confirm.command}`, ok: 'Run it', danger: true }))) return false;
		r = await api('POST', '/api/tools/plugins', { ...ctx.who, ...what, accept: r.confirm.sha256 });
		if (r.confirm) throw new Error('The command changed meanwhile. Try again.');
	}
	toast(`${r.message || 'Done.'} New chats use it from their start.`);
	return true;
}

const many = (n) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
export function pluginsSheet(ctx) {
	const q = new URLSearchParams(ctx.who), list = h('div', { class: 'tslist' }), markets = h('div', { class: 'tslist' }), note = h('div', { class: 'sub', role: 'status' }, `Asking ${ctx.name} what its marketplaces offer…`);
	const find = h('input', { class: 'field tsq', type: 'text', role: 'searchbox', enterkeyhint: 'search', placeholder: 'Search plugins', 'aria-label': 'Search plugins', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
	const from = h('input', { class: 'field', type: 'text', placeholder: 'owner/repo or https://…', 'aria-label': 'Marketplace to add', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
	const box = h('div', { id: 'tools-sheet', class: 'plug' }, h('button', { class: 'pill-btn sheet-back', type: 'button', onclick: ctx.back }, '← Tools & connectors'), h('h2', null, `Plugins for ${ctx.name}`),
		h('div', { class: 'sub tsnote' }, 'A plugin can add skills, MCP servers and hooks that run in every new chat. Install only what you trust.'), find, note, list, h('h3', { class: 'mt-3' }, 'Marketplaces'), markets);
	let run = 0, timer = null;
	const open = () => box.isConnected && !box.closest('[hidden]');
	// a button that does one thing and then reads the list again
	const act = (label, busy, what, cls = 'btn sm') => h('button', { class: cls, type: 'button', 'aria-label': `${label} ${what().id || what().name || ''}`.trim(), onclick: async (e) => {
		const b = e.currentTarget; b.disabled = true; b.textContent = busy;
		try { if (await pluginAct(ctx, what())) { if (what().action === 'market-add') from.value = ''; if (open()) await load(); return; } } catch (err) { fail(err); }
		b.disabled = false; b.textContent = label;
	} }, label);
	const add = act('Add', 'Adding…', () => ({ action: 'market-add', source: from.value.trim() })), adder = h('div', { class: 'row gap-2 mt-2' }, from, add);
	const row = (p) => h('div', { class: 'tsrow' }, h('span', { class: 'tsmain' }, h('b', null, p.name), h('span', { class: 'tsmeta' }, `${p.market}${p.installs ? ` · ${many(p.installs)} installs` : ''}`), p.about ? h('span', { class: 'tsline tsabout', title: p.about }, p.about) : null),
		p.installed ? h('span', { class: 'sub' }, 'installed') : act('Install', 'Installing…', () => ({ action: 'install', id: p.id })));
	const market = (m) => h('div', { class: 'tsrow' }, h('span', { class: 'tsmain' }, h('b', null, m.name), h('span', { class: 'tsmeta' }, m.from)),
		act('Refresh', 'Refreshing…', () => ({ action: 'market-update', name: m.name })), h('button', { class: 'btn sm', type: 'button', 'aria-label': `Remove ${m.name}`, onclick: async () => {
			if (!(await askConfirm({ title: `Remove “${m.name}”?`, body: `Its plugins are removed from ${ctx.name} too.`, ok: 'Remove', danger: true }))) return;
			try { if (await pluginAct(ctx, { action: 'market-remove', name: m.name }) && open()) await load(); } catch (e) { fail(e); }
		} }, 'Remove'));
	async function load() {
		const mine = ++run; q.set('q', find.value.trim());
		try {
			const r = await api('GET', `/api/tools/plugins?${q}`); if (mine !== run || !open()) return;
			note.textContent = !r.total ? 'Nothing on offer yet: add a marketplace below.' : !r.found ? 'Nothing matches.' : r.found > r.plugins.length ? `The ${r.plugins.length} ${find.value.trim() ? 'best matches' : 'most installed'} of ${r.found}.` : `${r.found} plugin${r.found === 1 ? '' : 's'}.`;
			list.replaceChildren(...r.plugins.map(row)); markets.replaceChildren(...r.markets.map(market), adder);
		} catch (e) { if (mine === run && open()) { note.textContent = `Could not read them: ${e.message}`; if (!adder.isConnected) markets.replaceChildren(adder); } }
	}
	find.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(load, 250); });
	from.addEventListener('keydown', (e) => { if (e.key === 'Enter' && from.value.trim()) add.click(); });
	ctx.openSheet(box); load();
}
