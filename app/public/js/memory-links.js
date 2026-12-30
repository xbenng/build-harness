// Linked projects on the Projects page (issue #153): one project's memory folders on several machines or profiles, linked by hand
// (GET /api/memory/links, lib/project-links.mjs). Pure: no DOM, nothing at load.
//   mergeLinked({folders, gaps}, links)  GET /api/memory's rows with each link's folders as one row: the lead (a folder on this computer
//     first, else the newest) carries `members` (every linked row, the lead first) and the notes, chats and problems of all of them.
//     A linked folder with chats and no memory yet joins its project's card instead of the "No memory yet" list.
//   suggestLinks({folders, gaps}, links)  folders with the same last name on different computers (this one and paired machines) that are
//     not linked together yet, one per profile: [{name, rows}]. A name only suggests: nothing is linked until a tap.
//   lastName(row)  a folder's last name, either slash (a Windows machine's paths), in any case
export const lastName = (r) => String(r.path || '').split(/[\\/]+/).filter(Boolean).pop()?.toLowerCase() || '';
const mkey = (a, f) => `${a}\0${f}`;
const local = (r) => !String(r.account).startsWith('m:');

export function mergeLinked({ folders = [], gaps = [] }, links = []) {
	const byKey = new Map(), groupOf = new Map();
	for (const r of folders) byKey.set(mkey(r.account, r.folder), { r, gap: false });
	for (const r of gaps) if (!byKey.has(mkey(r.account, r.folder))) byKey.set(mkey(r.account, r.folder), { r, gap: true });
	for (const l of links) {
		const here = l.members.map((m) => byKey.get(mkey(m.account, m.folder))).filter(Boolean);
		if (here.length < 2 || !here.some((x) => !x.gap)) continue; // a link shows once two of its folders are listed, one with memory
		for (const x of here) groupOf.set(x.r, { id: l.id, here });
	}
	const done = new Set(), out = [];
	for (const r of folders) {
		const g = groupOf.get(r); if (!g) { out.push(r); continue; }
		if (done.has(g.id)) continue; done.add(g.id);
		const rows = g.here.map((x) => x.r), mem = g.here.filter((x) => !x.gap).map((x) => x.r);
		const lead = mem.find(local) || [...mem].sort((a, b) => (b.lastWritten || 0) - (a.lastWritten || 0))[0];
		const types = {}; for (const m of mem) for (const [t, n] of Object.entries(m.types || {})) types[t] = (types[t] || 0) + n;
		const sum = (k) => rows.reduce((n, m) => n + (m[k] || 0), 0);
		out.push({ ...lead, link: g.id, members: [lead, ...rows.filter((m) => m !== lead)], notes: sum('notes'), chats: sum('chats'), problems: sum('problems'), types,
			indexLines: Math.max(...mem.map((m) => m.indexLines || 0)), lastWritten: Math.max(...mem.map((m) => m.lastWritten || 0)) || null, lastTidied: Math.max(...mem.map((m) => m.lastTidied || 0)) || null });
	}
	return { folders: out, gaps: gaps.filter((r) => !groupOf.has(r)) };
}

export function suggestLinks({ folders = [], gaps = [] }, links = []) {
	const linkOf = new Map(); for (const l of links) for (const m of l.members) linkOf.set(mkey(m.account, m.folder), l.id);
	const byName = new Map();
	for (const r of [...folders, ...gaps]) { const n = lastName(r); if (n) (byName.get(n) || byName.set(n, []).get(n)).push(r); }
	const out = [];
	for (const rows of byName.values()) {
		const accts = new Set(rows.map((r) => r.account)), machines = new Set(rows.map((r) => (local(r) ? '' : r.account)));
		if (machines.size < 2 || accts.size < rows.length || !rows.some((r) => folders.includes(r))) continue; // on two computers or more, one per profile (two of that name in one: no guess), one with memory
		const ids = rows.map((r) => linkOf.get(mkey(r.account, r.folder)));
		if (ids[0] && ids.every((x) => x === ids[0])) continue; // already one project
		out.push({ name: rows.find((r) => folders.includes(r)).name, rows });
	}
	return out;
}
