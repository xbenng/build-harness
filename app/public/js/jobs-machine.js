// "Runs on" for scheduled Claude jobs (lib/jobs-builtin.mjs `machine`): the picker, and the one line it changes in job.toml. Nothing runs at load.
import { h } from '/js/core.js';

// job.toml with machine = "<name>" set, or taken out (name empty). Only a top-level line counts: not one inside a prompt or a [table]
export function tomlMachine(toml, name) {
	const lines = String(toml || '').split('\n'), out = [], line = name ? `machine = ${JSON.stringify(name)}` : null;
	let quote = null, table = false, typeAt = -1, done = !line;
	for (const l of lines) {
		if (!quote && !table) {
			if (/^\s*\[/.test(l)) table = true;
			else if (/^\s*machine\s*=/.test(l)) { if (!done) { out.push(line); done = true; } continue; }
			else if (/^\s*type\s*=/.test(l)) typeAt = out.length + 1;
		}
		out.push(l);
		for (const m of (quote ? l : l.replace(/^\s*#.*/, '')).matchAll(/"""|'''/g)) quote = quote === m[0] ? null : quote || m[0];
	}
	if (!done) out.splice(Math.max(0, typeAt), 0, line);
	return out.join('\n');
}

// machines: [{ id, name, online }]; now: the job's machine ({ name, missing? }) or null. A name two machines share is written as the id
export function machinePick(machines, now, onPick) {
	const same = (a, b) => a.toLowerCase() === b.toLowerCase(), value = (m) => (machines.filter((x) => same(x.name, m.name)).length > 1 ? m.id : m.name);
	const sel = h('select', { class: 'field w-auto', 'aria-label': 'Runs on', onchange: () => onPick(sel.value) },
		h('option', { value: '' }, 'This computer (where build runs)'), machines.map((m) => h('option', { value: value(m) }, m.online ? m.name : `${m.name} (offline)`)),
		now?.missing ? h('option', { value: now.name }, `${now.name} (not paired)`) : null);
	const at = now && machines.find((m) => same(m.name, now.name) && (!now.id || now.id === m.id)); sel.value = now ? (at ? value(at) : now.name) : '';
	return sel;
}
