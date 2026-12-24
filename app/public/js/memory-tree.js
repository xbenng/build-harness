// The Projects page's folder tree (Ben's task board, 2026-12-16: "the projects page should be laid out hierarchically by folder
// structure: nested projects shown under their parent folders, collapsible, instead of a flat list"). Pure: no DOM, nothing at load.
// projectTree(rows, {root, home}) turns GET /api/memory's `folders` rows ({path, name, account, lastWritten, problems, ...}) into
//   [{kind: 'leaf', key, label, rows, newest}  one folder's card(s), one per profile
//    {kind: 'group', key, label, rows, children, count, newest, problems, accounts}]  a folder with projects inside; rows = its own
//   cards, count = the folders with memory inside it, problems and accounts = over the whole fold (its own cards too)
// Paths inside the workspace (root) nest by their path there, Home's subfolders under Home (~), anything else stands alone at the top.
// A folder with no memory of its own and one thing inside is folded into it ("projects/northwind"); siblings sort newest change first.
const segsOf = (r, root, home) => {
	const p = r.path;
	if (!p) return [`\0${r.folder || r.name}`]; // folder unknown: its own top-level entry
	if (root && p.startsWith(root + '/')) return p.slice(root.length + 1).split('/').filter(Boolean);
	if (home && p === home) return ['~'];
	if (home && p.startsWith(home + '/')) return ['~', ...p.slice(home.length + 1).split('/').filter(Boolean)];
	return [p];
};
const node = (seg, key) => ({ seg, key, rows: [], kids: new Map() });
export function projectTree(rows, { root = '', home = '' } = {}) {
	const top = node('', '');
	for (const r of rows) {
		let n = top;
		for (const s of segsOf(r, root, home)) { if (!n.kids.has(s)) n.kids.set(s, node(s, n.key ? `${n.key}/${s}` : s)); n = n.kids.get(s); }
		n.rows.push(r);
	}
	return convert(top).children || []; // no rows: the top is an empty leaf
}
// a row's own name when it is a plain one (Home, Scratch, a workspace folder), else the folder's last part(s) under its parent
const labelOf = (n, seg) => { const nm = n.rows[0]?.name; return nm && !nm.includes('/') ? nm : seg.startsWith('\0') ? seg.slice(1) : seg; };
function convert(n, prefix = '') {
	const seg = prefix + n.seg;
	const kids = [...n.kids.values()];
	if (!n.rows.length && kids.length === 1 && n.seg) return convert(kids[0], `${seg}/`); // nothing here but one folder: fold the two into one line
	const children = kids.map((k) => convert(k)).sort((a, b) => b.newest - a.newest || a.label.localeCompare(b.label));
	const own = Math.max(0, ...n.rows.map((r) => r.lastWritten || 0));
	const newest = Math.max(own, ...children.map((c) => c.newest));
	if (!children.length) return { kind: 'leaf', key: n.key, label: labelOf(n, seg), rows: n.rows, newest };
	const count = children.reduce((s, c) => s + (c.kind === 'group' ? c.count + (c.rows.length ? 1 : 0) : 1), 0); // folders with memory inside, not itself
	const problems = n.rows.reduce((s, r) => s + (r.problems || 0), 0) + children.reduce((s, c) => s + (c.kind === 'group' ? c.problems : c.rows.reduce((t, r) => t + (r.problems || 0), 0)), 0);
	const accounts = [...new Set([...n.rows.map((r) => r.account), ...children.flatMap((c) => (c.kind === 'group' ? c.accounts : c.rows.map((r) => r.account)))])];
	return { kind: 'group', key: n.key, label: labelOf(n, seg), rows: n.rows, children, count, newest, problems, accounts };
}
