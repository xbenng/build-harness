// What the Desktop page calls each desktop and computer, and what it says about them (Ben, 2026-12-23: the desktops were "hard to tell
// apart"): the name first (never a bare ":200"), its kind as an icon and a word, its state in words. Pure helpers, no DOM but icon():
// the tabs (desk.js), the home page (home.js), Add (add.js) and Remote computers (remote.js) all read them. Unit test: test/desk-look.test.mjs.
const P = {
	grid: '<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>',
	desk: '<rect x="3" y="4" width="18" height="12" rx="1.6"/><path d="M8.5 20h7M12 16v4"/>',
	win: '<path d="M4 6l7-1v6.5H4zM13 4.7l7-1v7.8h-7zM4 13.5h7V20l-7-1zM13 13.5h7v7.8l-7-1z"/>',
	mac: '<rect x="5" y="5" width="14" height="10" rx="1.5"/><path d="M2.5 19h19"/>',
	term: '<path d="M5 7l5 5-5 5M12 18h7"/>',
	eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
	link: '<path d="M9 12h6M8 8H7a4 4 0 0 0 0 8h1M16 8h1a4 4 0 0 1 0 8h-1"/>',
	chat: '<path d="M4 5.5h16v10H9l-4 3.5v-3.5H4z"/>',
	plus: '<path d="M12 5v14M5 12h14"/>', x: '<path d="M6 6l12 12M18 6L6 18"/>',
	more: '<g fill="currentColor" stroke="none"><circle cx="5.5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="18.5" cy="12" r="1.8"/></g>'
};
// one optical stroke, about 1.5 px on screen (design guide §7)
export function icon(name, size = 18) {
	const t = document.createElement('template');
	t.innerHTML = `<svg class="i" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${Math.min(2.4, 36 / size)}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[name] || P.desk}</svg>`;
	return t.content.firstChild;
}
export const osIcon = (os) => (/^win/i.test(os || '') ? 'win' : /^(darwin|mac)/i.test(os || '') ? 'mac' : /linux/i.test(os || '') ? 'term' : 'desk');
const osWord = (os) => (/^win/i.test(os || '') ? 'Windows' : /^(darwin|mac)/i.test(os || '') ? 'Mac' : /linux/i.test(os || '') ? 'Linux' : os || '');

// one of Ben's computers rather than a desktop that runs here: a tunnel machine, a paired machine's real screen. The home page lists
// them under Computers, and never takes a picture of their screen before they are chosen
export const isComputer = (d) => d.kind === 'tunnel' || (d.kind === 'machine' && !d.machine?.virtual);
export const nameOf = (d) => (d.remote?.host ? d.remote.host : d.kind === 'tunnel' ? d.display : d.kind === 'machine' ? (d.label || d.display) : d.kind === 'attach' ? `${d.display} ${d.label || ''}`.trim() : d.label || `Desktop ${d.id}`);
// { icon, word, cls }: cls picks the tint (home.css .k-*)
export function kindOf(d) {
	if (d.remote) return d.remote.protocol === 'vnc' ? { icon: 'mac', word: 'VNC', cls: 'k-mac' } : { icon: 'win', word: 'RDP', cls: 'k-win' };
	if (d.kind === 'tunnel') return { icon: osIcon(d.tunnel?.os), word: 'Tunnel', cls: `k-${osIcon(d.tunnel?.os)}` };
	if (d.kind === 'machine') return { icon: osIcon(d.machine?.os), word: d.machine?.virtual ? `On ${d.machine.name}` : 'Its own screen', cls: `k-${osIcon(d.machine?.os)}` };
	if (d.kind === 'attach') return { icon: 'eye', word: 'Other display', cls: 'k-desk' };
	return { icon: 'desk', word: 'Build desktop', cls: 'k-own' };
}
export const AGENT_LIVE_MS = 20_000;
export const agentLive = (d, now = Date.now()) => Boolean(d.agentAt) && now - d.agentAt < AGENT_LIVE_MS;
export const span = (ms) => { const m = Math.floor(Math.max(0, ms) / 60_000); return m < 60 ? `${m} min` : m < 48 * 60 ? `${Math.floor(m / 60)} h` : `${Math.floor(m / 1440)} days`; };
// { dot, text }: dot = live (Claude acting) | seen (someone watching) | idle
export function stateOf(d, now = Date.now()) {
	if (agentLive(d, now)) return { dot: 'live', text: `Claude ${d.agentDid && d.agentDid !== 'doing actions' ? d.agentDid : 'is working'}` };
	if (d.viewers) return { dot: 'seen', text: d.viewers === 1 ? 'Being watched' : `${d.viewers} watching` };
	const last = Math.max(d.seen || 0, d.agentAt || 0, d.created || 0);
	return { dot: 'idle', text: !last || now - last < 60_000 ? 'Just used' : `Idle ${span(now - last)}` };
}
// a card's ⋯ menu says the rest: the number Claude and the logs use, the size, who started it and when
export const factsOf = (d, now = Date.now()) => [d.kind === 'machine' || d.kind === 'tunnel' ? null : d.display, d.width ? `${d.width} × ${d.height}` : null, d.kind === 'attach' ? null : `started ${d.by === 'tool' ? 'by Claude' : 'by you'}${d.created ? ` ${now - d.created < 60_000 ? 'just now' : `${span(now - d.created)} ago`}` : ''}`].filter(Boolean).join(' · ');

const day = (ms) => new Date(ms).toLocaleDateString([], { month: 'short', day: 'numeric' });
/* Ben's computers, each once: a saved RDP/VNC host (GET /api/remote), a tunnel machine and a paired machine's real screen from the
   desktop list. A host the server matched to a tunnel machine (host.tunnel) is one row that says both ways in; `session` is the RDP/VNC
   desktop already open to it. go: what the row's button does: show | connect | password | open. */
export function computers(list, hosts) {
	const out = [], used = new Set();
	for (const x of hosts || []) {
		const t = x.tunnel ? list.find((d) => d.id === x.tunnel) || null : null, session = list.find((d) => d.remote?.host === x.name) || null, P2 = x.protocol === 'vnc' ? 'VNC' : 'RDP';
		if (t) used.add(t.id);
		const os = t?.tunnel?.os || (x.protocol === 'vnc' ? '' : 'windows');
		// a tunnel machine opens its own screen, with no login (the server does that first), so its RDP password does not matter to the button
		const pw = !t && (x.login === 'refused' || (x.login === 'missing' && x.protocol !== 'vnc'));
		const at = x.status?.at ? ` ${day(x.status.at)}` : '';
		const st = session ? { dot: 'seen', text: 'Open now' } : t ? { dot: 'on', text: 'Online' }
			: { missing: { dot: 'idle', text: 'No password yet' }, saved: { dot: 'idle', text: 'Not tried yet' }, ok: { dot: 'idle', text: `Login worked${at}` }, refused: { dot: 'bad', text: 'Password refused' }, failed: { dot: 'bad', text: `Could not reach it${at}` }, unavailable: { dot: 'bad', text: 'The vault is off' } }[x.login] || { dot: 'idle', text: x.login || '' };
		out.push({ key: `h:${x.name}`, name: x.name, icon: t ? osIcon(os) : x.protocol === 'vnc' ? 'mac' : 'win', how: [osWord(os), t ? `${P2} or tunnel` : P2].filter(Boolean).join(' · '), host: x, desk: t, session, state: st, go: session ? 'show' : pw ? 'password' : t ? 'open' : 'connect' });
	}
	for (const d of list) {
		if (!isComputer(d) || used.has(d.id)) continue;
		const os = d.tunnel?.os || d.machine?.os;
		out.push({ key: `d:${d.id}`, name: d.kind === 'machine' ? d.machine.name : d.display, icon: osIcon(os), how: [osWord(os), d.kind === 'tunnel' ? 'tunnel' : 'paired'].filter(Boolean).join(' · '), host: null, desk: d, session: null, state: d.agentAt && agentLive(d) ? { dot: 'live', text: 'Claude is working' } : { dot: 'on', text: 'Online' }, go: 'open' });
	}
	return out.sort((a, b) => a.name.localeCompare(b.name));
}
// the User box takes a Windows account whole ("corp\ben"); the server keeps domain and user apart
export const splitUser = (raw, protocol) => { const s = String(raw || '').trim(), i = protocol === 'rdp' ? s.indexOf('\\') : -1; return i < 0 ? { domain: '', user: s } : { domain: s.slice(0, i).trim(), user: s.slice(i + 1).trim() }; };
export const joinUser = (x) => (x?.domain && x.protocol !== 'vnc' ? `${x.domain}\\${x.user || ''}` : x?.user || '');
