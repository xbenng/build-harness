#!/usr/bin/env node
// Stdio MCP server that lets a Claude session drive build (see docs/features/build-control-and-concierge.md "Driving build from a session").
// Talks to the running server over its local control socket ($XDG_RUNTIME_DIR/build-ctl.sock, or BUILD_CTL_SOCKET);
// no cookies, no tokens: the socket's file mode is the credential. Windows host mode (docs/features/packaging.md): a copy of this file sits
// beside the Windows runner (runner/windows/build-mcp.mjs; a unit test keeps them identical) and talks to the server's TCP door instead:
// BUILD_CTL_URL=tcp://127.0.0.1:PORT plus BUILD_CTL_TOKEN (this chat's own token, sent as a Bearer header; lib/ctl-tokens.mjs). "This chat" = $CLAUDE_CODE_SESSION_ID, which build
// passes to every session it starts. No dependencies: the MCP handshake is a few JSON-RPC methods.
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// the app's site settings when this runs from the app; the copy beside the Windows runner has no ../lib, and takes the same from its environment
const { USER_NAME, USER_S, cap } = await import('../lib/site.mjs').catch((e) => {
	if (e?.code !== 'ERR_MODULE_NOT_FOUND' || !/lib[\\/]site\.mjs/.test(e.message)) throw e; // only "the app is not here"; a real error in site.mjs or its imports still shows
	const USER_NAME = process.env.USER_NAME || 'the user';
	return { USER_NAME, USER_S: `${USER_NAME}'s`, cap: (s) => s.charAt(0).toUpperCase() + s.slice(1) };
});
// BUILD_CTL_URL=tcp://HOST:PORT -> { host, port, token } (the TCP door), else null (the Unix socket)
export const ctlTcpTarget = (env = process.env) => {
	const m = /^tcp:\/\/(\[[^\]]+\]|[^:/]+):(\d+)\/?$/.exec(String(env.BUILD_CTL_URL || ''));
	return m ? { host: m[1].replace(/^\[|\]$/g, ''), port: Number(m[2]), token: env.BUILD_CTL_TOKEN || '' } : null;
};
export const sockPath = () => process.env.BUILD_CTL_SOCKET || path.join(process.env.XDG_RUNTIME_DIR || '', 'build-ctl.sock');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function api(method, p, body, socketPath = sockPath(), timeoutMs = 30_000) {
	return new Promise((resolve, reject) => {
		const data = body === undefined ? null : JSON.stringify(body);
		const tcp = ctlTcpTarget();
		const headers = { ...(data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}), ...(tcp ? { authorization: `Bearer ${tcp.token}` } : {}) };
		const req = http.request({ ...(tcp ? { host: tcp.host, port: tcp.port } : { socketPath }), path: p, method, headers }, (res) => {
			let s = ''; res.setEncoding('utf8'); res.on('data', (c) => (s += c));
			res.on('end', () => { let j; try { j = JSON.parse(s); } catch { j = { raw: s }; } res.statusCode >= 400 ? reject(new Error(j.error || (typeof j.raw === 'string' && j.raw.trim().slice(0, 200)) || `HTTP ${res.statusCode}`)) : resolve(j); });
		});
		req.on('error', (e) => reject(new Error(e.code === 'ENOENT' || e.code === 'ECONNREFUSED' ? `build is not listening on ${ctlTcpTarget() ? `${ctlTcpTarget().host}:${ctlTcpTarget().port}` : socketPath} (not deployed with the control socket, or restarting)` : e.message)));
		req.setTimeout(timeoutMs, () => req.destroy(new Error('timed out')));
		if (data) req.write(data);
		req.end();
	});
}

const chatId = (a) => {
	const id = a.chat && a.chat !== 'this' ? a.chat : process.env.CLAUDE_CODE_SESSION_ID;
	if (!UUID.test(id || '')) throw new Error('chat must be a session id (or omit it for this chat; no CLAUDE_CODE_SESSION_ID here)');
	return id;
};
const patch = (a, body) => { const id = chatId(a); return api('PATCH', `/api/sessions/${id}`, body).then((r) => ({ id, ...brief(r.status), ...linked(id, r.status?.title) })); };
const ORIGIN = (process.env.PUBLIC_ORIGIN || `http://localhost:${process.env.PORT || 3009}`).replace(/\/+$/, ''); // web links to chats (server.mjs's PUBLIC_ORIGIN)
/* Links to the chats a tool acts on (Ben, 2026-11-30: "make sure that most of the inter chat tools link the relevant chat"): a
   tool about ONE other chat adds linked: { id, title, link } (send to "auto" or "new" calls its `started`; old transcripts: dispatch and new_chat), and the page draws an
   "Open chat" link under the step from it (public/js/transcript.js chatPill; keep id first, then title). Not for this chat itself.
   A tool listing chats gives each row its own `link`. A result that can be long (a reply, a summary) puts it FIRST: the page's
   cache keeps only the first 300 characters of a result over 2000 (transcript.js slimEv), and the link must survive that. */
const chatUrl = (id) => `${ORIGIN}/#/s/${id}`;
const linked = (id, title) => (UUID.test(id || '') && id !== process.env.CLAUDE_CODE_SESSION_ID ? { linked: { id, title: title || null, link: chatUrl(id) } } : {});
const brief = (s = {}) => ({ title: s.title, state: s.state, model: s.model, effort: s.effort, project: s.project, account: s.account });
// a chat build runs: its process has BUILD_PROGRESS (lib/chat.mjs); terminal, --bg and Remote Control sessions have only the session id
const inBuild = () => UUID.test(process.env.CLAUDE_CODE_SESSION_ID || '') && Boolean(process.env.BUILD_PROGRESS || process.env.BUILD_CTL_TOKEN); // BUILD_CTL_TOKEN: a chat build started on a paired machine (no BUILD_PROGRESS there; lib/remote-machine.mjs buildctl)
const chatProp = { chat: { type: 'string', description: 'Session id of the chat to act on (the parameter is chat, not id). Omit it, or pass "this", for THIS chat (the one calling).' } };
/* Following the work this chat starts (lib/follows.mjs; Ben, 2026-11-20): optional, decided per start. `follow` left out takes
   Ben's default (App Settings, off unless he turned it on); he can switch it on the step in this chat whatever was chosen. */
const followProp = { follow: { type: 'boolean', description: `Follow this work: its updates (asking ${USER_NAME} something, finished with its last line such as Merged / Merged and deployed / Answered / Done, failed) come into THIS chat as status rows; a question or a failure starts a turn here, the rest you see with your next message. In the Concierge chat EVERY update (finished too) starts a turn with a "[Status update from build" note, exactly like a tracked send's (send with track: true already gives the Concierge those notes, so there follow is not needed). Omit it to use ${USER_S} default (off unless they turned it on); they can switch it on or off on this step. Pass true only when ${USER_NAME} asked you to keep an eye on it or this chat must act when it ends; false when they said not to.` } };
async function offerFollow(a, target) {
	const me = process.env.CLAUDE_CODE_SESSION_ID;
	if (!inBuild()) return undefined; // no build chat to deliver into
	try {
		const r = await api('POST', '/api/follows', { from: me, ...target, ...(typeof a.follow === 'boolean' ? { follow: a.follow } : {}) });
		if (r.skipped) return undefined;
		return { id: r.id, on: r.on, note: r.on ? `following: updates on this work come into this chat (${cap(USER_NAME)} can switch it off on this step)` : `not following (${cap(USER_NAME)} can switch it on on this step, or call follow_chat)` };
	} catch (e) { return { error: e.message }; }
}

// long-poll GET /reply in slices (each under the socket timeout) until the turn that took the message ends, or `timeoutS` passes
export async function waitReply(id, ask, timeoutS, poll = 25) {
	const t = Number(timeoutS); const end = Date.now() + (Number.isFinite(t) && t >= 0 ? Math.min(t, 3600) : 600) * 1000;
	for (;;) {
		const left = Math.max(0, Math.ceil((end - Date.now()) / 1000));
		const me = process.env.CLAUDE_CODE_SESSION_ID || '';
		const r = await api('GET', `/api/sessions/${id}/reply?ask=${encodeURIComponent(ask)}&wait=${Math.min(poll, left)}${UUID.test(me) ? `&from=${me}` : ''}`, undefined, sockPath(), (Math.min(poll, left) + 15) * 1000);
		// held for a deploy restart: the deploy waits for this (working) chat, so waiting here would stall both
		if (r.status === 'queued' && r.reason === 'restart') return { ...r, next: 'build is about to restart for an update; it is sent after that: call get_reply with this chat and ask later' };
		if (!['working', 'queued'].includes(r.status) || Date.now() >= end) return r.status === 'working' || r.status === 'queued' ? { ...r, timedOut: true, next: 'call get_reply with this chat and ask to keep waiting' } : r;
	}
}

/* ---------- list_chats (Ben, 2026-11-19: "show more of the summary info for each chat", "query chats by time", "when there's a
   search term, query beyond the first 50 chats") ---------- */
const DAY = 86400_000;
const dayStart = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
// a time phrase -> { at, end } in epoch ms (end: the end of a whole day/span named, else = at). Local time zone.
export function parseWhen(v, now = Date.now()) {
	if (v === undefined || v === null || v === '') return null;
	if (typeof v === 'number' && Number.isFinite(v)) return { at: v, end: v };
	const s = String(v).trim().toLowerCase();
	if (/^\d{11,14}$/.test(s)) return { at: Number(s), end: Number(s) };
	let m = s.match(/^(\d+(?:\.\d+)?)\s*(m|min|mins|minutes?|h|hrs?|hours?|d|days?|w|wks?|weeks?)(?:\s+ago)?$/);
	if (m) { const n = Number(m[1]), u = m[2][0]; const at = now - n * { m: 60_000, h: 3600_000, d: DAY, w: 7 * DAY }[u]; return { at, end: at }; }
	const today = dayStart(new Date(now));
	if (s === 'now') return { at: now, end: now };
	if (s === 'today') return { at: today, end: today + DAY };
	if (s === 'yesterday') { const at = dayStart(new Date(today - DAY / 2)); return { at, end: today }; }
	const wd = WEEKDAYS.findIndex((w) => w === s || w.slice(0, 3) === s);
	if (wd >= 0) { const back = (new Date(now).getDay() - wd + 7) % 7; const at = dayStart(new Date(today - back * DAY + DAY / 2)); return { at, end: dayStart(new Date(at + DAY + DAY / 2)) }; }
	m = s.match(/^(\d{4})-(\d\d)-(\d\d)$/);
	if (m) { const at = new Date(+m[1], +m[2] - 1, +m[3]).getTime(); return { at, end: new Date(+m[1], +m[2] - 1, +m[3] + 1).getTime() }; }
	m = s.match(/^(\d{4})-(\d\d)-(\d\d)[ t](\d\d?):(\d\d)(?::(\d\d))?$/);
	if (m) { const at = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)).getTime(); return { at, end: at }; }
	const t = Date.parse(String(v));
	if (Number.isFinite(t)) return { at: t, end: t };
	throw new Error(`can't read the time "${v}": use "2h", "3d", "today", "yesterday", "monday", "2026-11-18", "2026-11-18 14:00" or an ISO time`);
}
// local time with its offset, e.g. 2026-11-18T14:03-08:00
export function localIso(ms) {
	const d = new Date(ms), p = (n) => String(n).padStart(2, '0'), off = -d.getTimezoneOffset();
	return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}${off >= 0 ? '+' : '-'}${p(Math.floor(Math.abs(off) / 60))}:${p(Math.abs(off) % 60)}`;
}
export function ago(ms, now = Date.now()) {
	const s = Math.max(0, Math.round((now - ms) / 1000));
	return s < 90 ? `${s}s` : s < 5400 ? `${Math.round(s / 60)}m` : s < 129600 ? `${Math.round(s / 3600)}h` : `${Math.round(s / 86400)}d`;
}
// a chat's wake-ups (lib/wakes.mjs brief, on the list row as wakeList): the count, when the soonest fires at the latest (its time
// trigger, else its deadline) and what it waits for; overdue = that moment has passed by over a minute and it still waits
export const WAKE_LATE_MS = 60_000;
export function wakeFields(s, now = Date.now(), full = false) {
	const l = Array.isArray(s?.wakeList) ? s.wakeList : [];
	if (!l.length) return {};
	const w = l[0];
	return { wakes: l.length, nextWake: localIso(w.next), nextWakeFor: w.label, ...(now - w.next > WAKE_LATE_MS ? { wakeOverdue: true } : {}),
		...(full ? { wakeups: l.map((x) => ({ id: x.id, for: x.label, next: localIso(x.next), ...(now - x.next > WAKE_LATE_MS ? { overdue: true } : {}), message: x.message })) } : {}) };
}
const clip = (t, n) => { t = String(t || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
export function chatRow(s, now = Date.now()) {
	return { id: s.id, title: s.title, link: chatUrl(s.id), project: s.project, account: s.account, state: { running: 'working', requires_action: 'waiting' }[s.state] || s.state,
		...(s.pinned ? { pinned: true } : {}), ...(s.sectionName ? { section: s.sectionName } : {}), ...(s.unread ? { unread: true } : {}), ...(s.bg ? { background: s.bg } : {}), ...(s.queued ? { queued: s.queued } : {}), ...(s.archivedRow ? { archived: true } : {}), ...wakeFields(s, now),
		model: s.model, ...(s.origin ? { origin: s.origin } : {}), ...(s.context != null ? { context: s.context } : {}),
		created: s.createdAt ? localIso(s.createdAt) : null, last: localIso(s.last), ago: ago(s.last, now),
		first: clip(s.firstPrompt, 200), latest: clip(s.preview, 300),
		...(s.summary?.text ? { summary: clip(s.summary.text, 600), summaryUpTo: s.summary.upTo } : {}),
		...(s.hit ? { match: clip(typeof s.hit === 'string' ? s.hit : s.hit.text, 220) } : {}) };
}
// a picker project by name: exact first (a workspace folder "scratch" shadowed build's Scratch), then case-insensitive, then a prefix
// only when ONE project has it (the first of several prefix matches used to be taken silently)
export function findProject(projects, name) {
	const want = String(name).toLowerCase();
	const p = projects.find((x) => x.name === String(name)) || projects.find((x) => x.name.toLowerCase() === want);
	if (p) return p;
	const pre = projects.filter((x) => x.name.toLowerCase().startsWith(want));
	if (pre.length === 1) return pre[0];
	if (pre.length > 1) throw new Error(`project "${name}" could be ${pre.map((x) => x.name).join(', ')}: give the full name`);
	throw new Error(`no project "${name}". Projects: ${projects.map((x) => x.name).join(', ')}`);
}
// with machines (lib/machine-projects.mjs): `machine` = a paired machine's name or id, "local", "default" (the profile's default machine,
// `def`), or empty = this computer's projects first, then a project only one machine has. Returns the project with its machine ('local' or an id).
export function findMachineProject({ projects, machines = [], machineProjects = [] }, name, machine, def = 'local') {
	const m = String(machine || '').trim().toLowerCase(), want = m === 'default' ? def : m;
	const mach = want && want !== 'local' && want !== 'this computer' ? machines.find((x) => x.id === want) || machines.find((x) => x.name.toLowerCase() === want) || machines.find((x) => x.name.toLowerCase().startsWith(want)) : null;
	if (want && want !== 'local' && want !== 'this computer' && !mach) throw new Error(`no machine "${machine}". Machines: this computer${machines.map((x) => `, ${x.name}`).join('')}`);
	const label = (x) => x.machineName ? `${x.name} (on ${x.machineName})` : x.name;
	// not found: every machine's projects, each with its machine, so the next call can be right (not only the one machine looked in)
	const everywhere = () => [...projects.map((x) => x.name), ...machineProjects.filter((x) => !x.offline).map(label)].join(', ');
	const asMachine = machines.find((x) => x.name.toLowerCase() === String(name).trim().toLowerCase() || x.id === String(name).trim());
	if (asMachine) throw new Error(`"${name}" is a machine, not a project: pass machine: "${asMachine.name}" with project "Home" or one of its projects (${machineProjects.filter((x) => x.machine === asMachine.id).slice(0, 15).map((x) => x.name).join(', ') || 'Home'})`);
	const miss = (e) => { throw new Error(`${e.message.replace(/\. Projects: .*$/, '')}. Projects: ${everywhere()}. Or send to "auto" with a hint: the router knows where every project lives`); };
	try { if (mach) return { ...findProject(machineProjects.filter((x) => x.machine === mach.id).map((x) => ({ ...x })), name), machine: mach.id }; } catch (e) { if (/could be/.test(e.message)) throw e; miss(e); }
	if (want) try { return { ...findProject(projects, name), machine: 'local' }; } catch (e) { if (/could be/.test(e.message)) throw e; miss(e); }
	try { return { ...findProject(projects, name), machine: 'local' }; } catch (e) {
		const there = machineProjects.filter((x) => x.name.toLowerCase() === String(name).toLowerCase());
		if (there.length === 1) return { ...there[0] };
		if (there.length > 1) throw new Error(`project "${name}" is on several machines: ${there.map(label).join(', ')}. Pass machine`);
		if (/could be/.test(e.message)) throw e;
		miss(e);
	}
}
const LIST_ALL = 2000; // the server's cap on /api/sessions
// default 100 rows, the first 20 in full, the rest short (Ben, 2026-12-09: 20 was too few; 100 full rows would be ~25k tokens)
export const LIST_DEFAULT = 100, LIST_FULL = 20;
const slimRow = (s, now) => ({ id: s.id, title: s.title, link: chatUrl(s.id), project: s.project, ...(s.machineName ? { machine: s.machineName } : {}), account: s.account, state: { running: 'working', requires_action: 'waiting' }[s.state] || s.state,
	...(s.pinned ? { pinned: true } : {}), ...(s.sectionName ? { section: s.sectionName } : {}), ...(s.unread ? { unread: true } : {}), ...(s.archivedRow ? { archived: true } : {}), ...(s.wakes ? { wakes: s.wakes } : {}), ago: ago(s.last, now), short: true });
export async function listChats(a, call = api, now = Date.now()) {
	const scope = a.scope === 'archive' ? 'archive' : 'main', q = String(a.q || '').trim();
	const limit = Math.max(1, Math.min(Number(a.limit) || LIST_DEFAULT, 500));
	const since = parseWhen(a.since, now), until = parseWhen(a.until, now), by = a.by === 'created' ? 'created' : 'last';
	let rows, pending = 0, capped = false;
	if (q) { // the sidebar's search over every chat (transcripts too), hits only (no cap at the first N chats)
		const r = await call('POST', '/api/search', { q, all: scope === 'archive', limit: 5000 });
		rows = r.rows.filter((x) => (scope === 'archive') === Boolean(x.archivedRow)); pending = r.pending || 0;
	} else { // every row (the server's cap, 2000), not just `limit`: matched must be the true total so a cut-off list says so (2026-12-09:
		// asking for only 20 made matched 20 and hid the `more` note; an agent took 20 newest chats for all of them). ~1000 rows is ~30 ms.
		rows = (await call('GET', `/api/sessions?${new URLSearchParams({ scope, limit: String(LIST_ALL) })}`)).sessions; capped = rows.length >= LIST_ALL;
	}
	const when = (s) => (by === 'created' ? s.createdAt || s.last : s.last);
	if (a.project) { const p = String(a.project).toLowerCase(); rows = rows.filter((s) => String(s.project || '').toLowerCase() === p); }
	if (a.account) rows = rows.filter((s) => s.account === a.account);
	// his sidebar sections (lib/sections.mjs): each row says which one it is filed in; `section` keeps only that one's chats
	const secs = new Map(((await call('GET', '/api/sections').catch((e) => { if (a.section != null) throw e; return null; }))?.sections || []).map((x) => [x.id, x.name])); // a filter by section needs the list; plain rows do without
	for (const s of rows) s.sectionName = (s.section && secs.get(s.section)) || null;
	if (a.section != null) { const w = String(a.section).trim().toLowerCase(); if (w && ![...secs.values()].some((n) => n.toLowerCase() === w)) throw new Error(`no section "${a.section}". Sections: ${[...secs.values()].join(', ') || 'none yet'}`); rows = rows.filter((s) => (s.sectionName || '').toLowerCase() === w); } // '' = chats in no section
	if (since) rows = rows.filter((s) => when(s) >= since.at);
	if (until) rows = rows.filter((s) => when(s) < until.end);
	const shown = rows.slice(0, limit);
	// rows the server has no preview for yet (terminal sessions build never ran): the sidebar's lazy preview, 60 a request
	const need = shown.slice(0, LIST_FULL).filter((s) => !s.preview).map((s) => s.id);
	for (let i = 0; i < need.length; i += 60) {
		try { const { previews } = await call('POST', '/api/previews', { ids: need.slice(i, i + 60) }); for (const s of shown) if (previews[s.id]) s.preview = previews[s.id]; } catch {}
	}
	return { matched: rows.length, shown: shown.length, ...(since || until ? { window: { by, ...(since ? { since: localIso(since.at) } : {}), ...(until ? { until: localIso(until.end) } : {}) } } : {}),
		...(pending ? { note: `the search index is still reading ${pending} transcript(s); ask again shortly for complete results` } : {}),
		...(rows.length > shown.length ? { more: `${rows.length - shown.length}${capped ? '+' : ''} more not shown: raise limit, or narrow with q (searches every chat) or project` } : {}), chats: shown.map((s, i) => (i < LIST_FULL ? chatRow(s, now) : slimRow(s, now))) };
}

/* How a send reaches a working chat (Ben, 2026-11-19: "it shouldn't exactly interrupt. it should send it so that it sees it on
   next convenient running turn"): `now` (default) goes into the running turn; `after` waits behind it (sent as queue: true);
   `interrupt` cuts it and needs `cut: true`, because tool processes started between 2026-11-18 and this change send a bare
   `when: "interrupt"` by default, which the server now reads as `now`. */
export const sendWhen = (when) => (when === 'after' ? { when: 'after', queue: true } : when === 'interrupt' ? { when: 'interrupt', cut: true } : { when: 'now' });

export const TOOLS = [
	{ name: 'list_chats', description: 'Find build chats. Without q, project or since, you get only the 100 NEWEST chats (limit, default 100, max 500; pinned first, then newest message first), which overnight job chats can fill: when the user names a topic or a chat ("the CSB BOM chat"), pass `q` (the same full-text search as the sidebar: titles, first prompts AND transcripts, fuzzy, best match first, over EVERY chat, not just recent ones) and/or `project`. Filter by time with since/until (by last message, or by: "created"). The first 20 rows are full: id, title, project, account, state, model, created, last (local time) and ago, the first prompt, the latest message, a summary if get_chat_summary made one, with q the matching snippet, and for a chat with wake-ups pending (wake_me) wakes, nextWake (local time the soonest fires at the latest), nextWakeFor and wakeOverdue when that time has passed. Rows after the 20th are short (short: true): id, title, link, project, account, state, ago and the pinned/unread flags (and wakes, the count of wake-ups pending); for more on one, use get_chat_summary or narrow the list so it comes in the first 20. Returns { matched, shown, more?, chats }: matched is the true number of chats that fit ("+" in `more` when there were over 2000 to look through); when it is larger than shown, `more` says how many were left out. matched equal to shown with no `more` means the list is complete. Unknown parameters are an error.',
		input: { scope: { type: 'string', enum: ['main', 'archive'], description: 'main (default) or archived chats' }, q: { type: 'string', description: 'search text: searches titles, first prompts and transcripts of ALL chats, ranked by relevance. Use it whenever looking for a chat by topic or name.' }, project: { type: 'string', description: 'exact project (folder) name, case-insensitive, e.g. "csb", "build-harness", "Home"; looks through every chat, not just recent ones (still cut to limit)' }, account: { type: 'string', enum: ['personal', 'work'] }, section: { type: 'string', description: `only chats filed in this sidebar section (its name, case-insensitive; "" = chats in no section). Rows show the section a chat is filed in as \`section\`.` },
			since: { type: 'string', description: 'only chats active at or after this time: "2h", "3d", "1w" ago, "today", "yesterday", a weekday ("monday" = the latest one), a date "2026-11-18" (local, start of day), a local time "2026-11-18 14:00", an ISO time, or epoch ms' },
			until: { type: 'string', description: 'only chats active before this time; same forms as since, a whole day means its END (since: yesterday, until: yesterday = yesterday only)' },
			by: { type: 'string', enum: ['last', 'created'], description: 'which time since/until test: last message (default) or when the chat was created' },
			limit: { type: 'number', description: 'rows to return, default 100 (max 500); only the first 20 are full rows' } },
		run: async (a) => listChats(a) },
	{ name: 'chat_status', description: 'What build chats are doing. With `chat`: that chat (title, project, state, model, effort, context, last-message summary). Without: build-wide, every chat that is working, waiting for an answer, has unread output or has a wake-up pending (wake_me), plus how many are working. state is working | waiting (needs an answer) | idle | asleep. A chat with wake-ups pending has wakes (how many), nextWake (local time the soonest fires at the latest), nextWakeFor (what it waits for) and wakeOverdue when that time has passed; with `chat`, also wakeups (each one with its message).',
		input: { chat: { type: 'string', description: 'Session id, or "this". Omit for build-wide.' } },
		run: async (a) => {
			const rows = (await api('GET', '/api/sessions?scope=main&limit=300')).sessions;
			const one = (s) => ({ id: s.id, title: s.title, link: chatUrl(s.id), project: s.project, account: s.account, state: { running: 'working', requires_action: 'waiting' }[s.state] || s.state, background: s.bg, unread: s.unread, model: s.model, context: s.context, last: (s.preview || '').replace(/\s+/g, ' ').slice(0, 240), ...wakeFields(s, Date.now(), Boolean(a.chat)) });
			if (a.chat) {
				const id = chatId(a); const row = rows.find((s) => s.id === id);
				const st = (await api('GET', `/api/sessions/${id}`)).status || {};
				return { ...(row ? one(row) : { id, title: st.title, link: chatUrl(id), state: st.state, ...wakeFields(st, Date.now(), true) }), effort: st.effort, mode: st.mode, queued: (st.queued || []).length, ...linked(id, row?.title || st.title) };
			}
			const h = await api('GET', '/healthz');
			return { working: h.working, restartPending: h.restartPending, chats: rows.filter((s) => s.state !== 'idle' && s.state !== 'asleep' || s.bg || s.unread || s.wakes).map(one) };
		} },
	/* send (Ben, 2026-12-11: "can we deprecate dispatch and roll its function into just the send chat for the concierge?", then
	   "One 'send' tool", "should track as a parameter", "Remove now"): one tool for every hand-off, replacing dispatch,
	   send_message, send_message_with_reply and new_chat. `to` says where, always explicitly: "auto" = the board's router (a card,
	   always tracked), a chat id = that chat, "new" = a fresh chat in `project`. track: true gives a named or new chat a board card
	   too (lib/board-track.mjs). The follow labels stay the old tool names (lib/follows.mjs FOLLOW_TOOLS: what the chat sheet shows). */
	{ name: 'send', description: `DANGER-SENSITIVE: hands work or a message to ANOTHER chat, which starts working on it (spends tokens, may edit files). Only when ${USER_NAME} asked for it to go to another chat. When relaying what ${USER_NAME} said (above all by voice), include their words verbatim in quotes beside your summary, so numbers and names reach the chat unchanged. \`to\` (required) picks the target:
- "auto": NEW work through build's task dispatcher (the board's router): it picks the project and an open chat on the same topic or starts a new one, sizes model and effort (unless you pass model/effort, or ${USER_NAME} named them), adds the board's rules (risky wording: the chat asks ${USER_NAME} on a question card before that step; chats-at-once limit; new branch) and starts it at once. Always tracked on the board. \`hint\`: an account (personal or work) or a project/chat name to steer it. Returns outcome: started (chat, title = the card's, project, newChat, url, started: { id, title, link }: give ${USER_NAME} that link) | waiting (no free slot; it starts by itself) | needs_ok | needs_answer | failed.
- a chat's session id (from list_chats; find it with q first): that chat, as a message prefixed with a line saying it came from another chat. Cannot be this chat. \`when\` matters only if it is working. reply: true = get its WHOLE reply back: in a build chat it runs in the BACKGROUND by default (returns status sent with an ask id at once; when that chat's turn ends build posts the reply into THIS chat as a new message headed "[Background reply from build chat ...]"; carry on or end your turn, do not poll); background: false waits in this call (always from a subagent) and returns status replied | waiting | working (call get_reply with the chat and ask id to keep waiting) | queued | held | failed | unknown. Without reply it returns sent: true.
- "new": a fresh chat in \`project\` (as in the picker: Home, Scratch or a workspace folder, or a paired machine's project with \`machine\`), optionally \`account\`, \`machine\`, \`model\`, \`effort\`; \`text\` is its first message. Only when ${USER_NAME} asks for a new or separate chat; otherwise "auto". Returns id, url, project and started: { id, title, link }.
track: true (a chat id or "new") puts the work on the task board too: a card that moves on the chat's closing status line (the chat is told to end with one), a push to ${USER_NAME} when it finishes, and an entry in recent_updates. Use it for work ${USER_NAME} will want to hear the outcome of; leave it out for a quick note or question. "auto" is always tracked.`,
		input: {
			to: { type: 'string', description: '"auto" (the router), a chat\'s session id (from list_chats), or "new" (with project)' },
			text: { type: 'string', description: `the work or message, in ${USER_S} own words where you are passing theirs on` },
			track: { type: 'boolean', description: 'a board card for it (a chat id or "new"); "auto" is always tracked' },
			reply: { type: 'boolean', description: 'to a chat id only: get its whole reply back (see background)' },
			background: { type: 'boolean', description: 'with reply: default true inside a build chat (the reply arrives as a new message); false = wait in this call (subagents: always false)' },
			timeout_s: { type: 'number', description: 'with reply and background: false: seconds to wait (default 600, max 3600)' },
			when: { type: 'string', enum: ['now', 'after', 'interrupt'], description: `to a chat id only, and only when it is working. now (default) = into its running turn: it sees it at its next step and carries on, nothing is cut; after = wait behind its current turn (only when told not to disturb it); interrupt = stop its running turn (the work in progress is dropped) and start a new turn with this, only when ${USER_NAME} asks for the chat to be stopped. An interrupt never cuts a chat waiting on ${USER_NAME}, on another chat's reply, or a build restart: it goes in like now.` },
			project: { type: 'string', description: 'with to "new": project name as in the picker (case-insensitive; a unique prefix works)' },
			account: { type: 'string', enum: ['personal', 'work'], description: 'with to "new": which profile runs it (default: build\'s default account); with "auto" it pins the account' },
			hint: { type: 'string', description: 'with to "auto": a project or chat name to steer the router' },
			machine: { type: 'string', description: 'with "auto" or "new", only when paired machines exist: the computer the chat runs on: a machine\'s name, "local" (this computer, where build runs) or "default" (the profile\'s default machine). Leave it out unless asked: "auto" then picks the machine of the project or of similar recent chats, else the default; "new" takes this computer\'s project of that name, else the one machine that has it. list_chats shows each chat\'s machine' },
			model: { type: 'string', description: 'with "auto" or "new": opus, sonnet, haiku, fable, a full id, or "default"; omit to let the router size it ("auto") or take the profile default ("new")' },
			effort: { type: 'string', description: 'with "auto" or "new": low, medium, high, xhigh, max, or "default"' },
			...followProp },
		required: ['to', 'text'],
		run: async (a) => {
			const to = String(a.to || '').trim(), text = String(a.text ?? ''), me = process.env.CLAUDE_CODE_SESSION_ID;
			if (!text.trim()) throw new Error('text is empty');
			const only = (names, where) => { const bad = names.filter((k) => a[k] !== undefined && a[k] !== null && a[k] !== ''); if (bad.length) throw new Error(`${bad.join(', ')} ${bad.length > 1 ? 'go' : 'goes'} only with ${where}`); };
			if (to === 'auto') {
				if (a.track === false) throw new Error('to "auto" is always tracked (the board card is how the router works); leave track out');
				only(['reply', 'background', 'timeout_s', 'when'], 'to: a chat id'); only(['project'], 'to "new" (for "auto" pass a project name as hint)');
				const r = await api('POST', '/api/board/dispatch', { text, hint: a.hint, account: a.account, machine: a.machine, model: a.model, effort: a.effort, from: me || undefined });
				const follow = r.card && r.outcome !== 'failed' ? await offerFollow(a, { card: r.card, ...(r.chat ? { target: r.chat } : {}), tool: 'dispatch', title: r.title }) : undefined;
				return { ...(follow ? { follow } : {}), to: 'auto', tracked: Boolean(r.card), ...r };
			}
			if (to === 'new') {
				if (!a.project) throw new Error('to "new" needs project (as in the picker: Home, Scratch, or a workspace folder)');
				only(['reply', 'background', 'timeout_s', 'when'], 'to: a chat id'); only(['hint'], 'to "auto"');
				const all = await api('GET', '/api/projects');
				const p = findMachineProject(all, a.project, a.machine, all.newMachines?.[a.account || Object.keys(all.newMachines || {})[0]] || 'local');
				const { id, status } = await api('POST', '/api/sessions', { cwd: p.path, ...(a.account ? { account: a.account } : {}), ...(p.machine !== 'local' ? { machine: p.machine } : {}) });
				if (a.model) await api('PATCH', `/api/sessions/${id}`, { model: String(a.model) });
				if (a.effort) await api('PATCH', `/api/sessions/${id}`, { effort: String(a.effort) });
				// the chat exists now: a card that cannot be made leaves the work untracked rather than an empty chat behind
				let t = null, trackError; if (a.track) { try { t = await api('POST', '/api/board/track', { session: id, text, from: me, newChat: true }); } catch (e) { trackError = e.message; } }
				try { await api('POST', `/api/sessions/${id}/messages`, { text: t ? `${text}\n\n${t.note}` : text }); }
				catch (e) { if (t) await api('POST', `/api/board/track/${t.card}/cancel`).catch(() => {}); throw e; }
				const st = (await api('GET', `/api/sessions/${id}`).catch(() => null))?.status || status;
				const follow = await offerFollow(a, { target: id, ...(t ? { card: t.card } : {}), tool: 'new_chat' });
				// started: the same block as "auto"'s (lib/board.mjs result()); the page draws the chat link from it (transcript.js chatPill)
				const link = chatUrl(id), title = st?.title && st.title !== 'New session' ? st.title : null;
				return { ...(follow ? { follow } : {}), to: 'new', id, url: link, ...brief(st), project: st?.project || p.name, ...(t ? { tracked: true, card: t.card } : {}), ...(trackError ? { tracked: false, trackError } : {}), started: { id, title, link } };
			}
			if (!UUID.test(to)) throw new Error('to must be "auto", "new", or a chat\'s session id (find it with list_chats q)');
			only(['project', 'hint', 'model', 'effort', 'account', 'machine'], 'to "auto" or "new" (a chat keeps its own folder, account, machine and model)');
			if (!a.reply) only(['background', 'timeout_s'], 'reply: true');
			const id = to; if (id === me) throw new Error('that is this chat; just do the work');
			const t = a.track ? await api('POST', '/api/board/track', { session: id, text, from: me }) : null;
			const body = t ? `${text}\n\n${t.note}` : text;
			let r;
			try {
				if (!a.reply) {
					const from = me ? ` ${me}` : '';
					r = { sent: true, ...(await api('POST', `/api/sessions/${id}/messages`, { text: `[Message sent from another build chat${from} via build tools]\n${body}`, ...sendWhen(a.when) })) };
				} else {
					// background by default (Ben, 2026-11-19: "send message with reply should be asynchronous by default"); outside a build
					// chat there is nowhere to post the reply, so there it waits unless background: true was asked for (an error)
					let bg = a.background === true || (a.background !== false && inBuild());
					if (bg && !inBuild()) throw new Error('background needs this to run inside a build chat (the reply is posted into it); leave background out to wait for the reply');
					const ask = (b) => api('POST', `/api/sessions/${id}/ask`, { text: body, from: UUID.test(me || '') ? me : undefined, ...(b ? { background: true } : {}), ...sendWhen(a.when) });
					let res;
					// a claude started from a build chat's shell inherits BUILD_PROGRESS but is no chat build runs: the server refuses the
					// background (before sending anything), so a DEFAULTED background falls back to waiting as before
					try { res = await ask(bg); }
					catch (e) { if (!(bg && a.background !== true && /only from a chat build is running/.test(e.message))) throw e; bg = false; res = await ask(false); }
					const { ask: askId, preempted, why, queued } = res;
					r = bg ? { status: 'sent', background: true, id, ask: askId, queued: Boolean(queued), next: 'carry on and do not wait for it: the reply arrives in this chat as a new message once that chat has finished its turn and this chat is idle (a get_reply that reads the final reply itself cancels that message)' } : await waitReply(id, askId, a.timeout_s);
					if (a.when === 'interrupt') r = { ...r, preempted: Boolean(preempted), ...(why ? { why } : {}) };
				}
			} catch (e) { if (t) await api('POST', `/api/board/track/${t.card}/cancel`).catch(() => {}); throw e; }
			const follow = a.reply ? undefined : await offerFollow(a, { target: id, ...(t ? { card: t.card } : {}), tool: 'send_message' });
			return { ...linked(id, r.title), ...(follow ? { follow } : {}), to: id, id, ...(t ? { tracked: true, card: t.card } : {}), ...r };
		} },
	{ name: 'get_reply', description: 'Keep waiting for (or re-read) the reply to a message sent with send and reply: true: pass the same chat and its ask id. Same result shape. With background: true it does not wait: a reply that is ready is returned at once, otherwise build posts it into THIS chat as a new message when it is ready (status sent).',
		input: { chat: { type: 'string', description: 'the session id the message went to' }, ask: { type: 'string', description: 'the ask id send (reply: true) returned' }, timeout_s: { type: 'number', description: 'seconds to wait (default 600, max 3600; 0 = just look)' }, background: { type: 'boolean', description: 'true = do not wait; the reply arrives in this chat as a new message' } }, required: ['chat', 'ask'],
		run: async (a) => {
			const id = chatId({ chat: a.chat }), ask = String(a.ask || '');
			if (a.background !== true) { const r = await waitReply(id, ask, a.timeout_s); return { ...linked(id, r.title), ...r }; }
			const me = process.env.CLAUDE_CODE_SESSION_ID;
			if (!inBuild()) throw new Error('background needs this to run inside a build chat (the reply is posted into it)');
			const now = await waitReply(id, ask, 0);
			if (!['working', 'queued', 'waiting', 'held'].includes(now.status)) return { ...linked(id, now.title), ...now };
			await api('POST', `/api/sessions/${id}/watch`, { ask, from: me });
			return { ...linked(id, now.title), status: 'sent', background: true, id, ask, was: now.status, next: 'carry on; the reply will arrive in this chat as a new message when it is ready' };
		} },
	{ name: 'recent_updates', description: `The concierge calls this at the START of every turn; any chat may. What the work YOU (this chat) put on the board (send to "auto", or with track: true) has done since \`since\` (epoch ms; use \`now\` from your previous call, or omit for everything recent): working, finished (with the start of its reply), waiting for ${USER_S} answer, needs their OK. Returns { now, updates }. Report only what is new to ${USER_NAME}.`,
		input: { since: { type: 'number', description: 'epoch ms; default: last 6 hours' } },
		run: async (a) => {
			const since = Number(a.since) || Date.now() - 6 * 3600_000; const me = process.env.CLAUDE_CODE_SESSION_ID;
			const r = await api('GET', `/api/board/updates?since=${since}${me ? `&from=${encodeURIComponent(me)}` : ''}`);
			let following; try { if (UUID.test(me || '')) following = (await api('GET', `/api/follows?watcher=${me}`)).follows.filter((f) => f.on && !f.ended).map((f) => ({ id: f.id, chat: f.target, title: f.title, link: chatUrl(f.target), ...(f.last ? { last: f.last.text } : {}) })); } catch {}
			if (Array.isArray(r?.updates)) r.updates = r.updates.map((u) => (UUID.test(u.chat || '') ? { ...u, link: chatUrl(u.chat) } : u));
			return { ...r, ...(following ? { following } : {}) };
		} },
	{ name: 'follow_chat', description: `Follow another chat's work, or stop following it: while followed, its updates (asking ${USER_NAME} something, finished with its last line such as Merged / Merged and deployed / Answered / Done, failed) come into THIS chat as status rows; a question or a failure starts a turn here, the rest you see with your next message (in the Concierge chat every update, finished too, starts a turn with a "[Status update from build" note, like a tracked send's). Work you started with send already has a follow on its step (off unless it was chosen); this switches that one if there is one. Use it when ${USER_NAME} asks you to keep an eye on a chat, or to stop.`,
		input: { chat: { type: 'string', description: 'The chat to follow (session id from list_chats).' }, stop: { type: 'boolean', description: 'true = stop following it' }, until: { type: 'string', enum: ['done', 'always'], description: 'done (default) = until its last line closes the work (Merged, Merged and deployed, Answered, Done, Not done) or a week passes; always = until stopped' } }, required: ['chat'],
		run: async (a) => {
			const id = chatId({ chat: a.chat }), me = process.env.CLAUDE_CODE_SESSION_ID;
			if (id === me) throw new Error('that is this chat');
			if (!inBuild()) throw new Error('following needs this to run inside a build chat (the updates are posted into it)');
			const mine = (await api('GET', `/api/follows?watcher=${me}`)).follows.filter((f) => !f.ended && f.target === id);
			if (a.stop) { for (const f of mine) await api('PATCH', `/api/follows/${f.id}`, { stop: true }); return { chat: id, following: false, stopped: mine.length, ...linked(id, mine[0]?.title) }; }
			const r = mine.length ? await api('PATCH', `/api/follows/${mine[mine.length - 1].id}`, { on: true }) : await api('POST', '/api/follows', { from: me, target: id, tool: 'manual', follow: true, ...(a.until ? { until: a.until } : {}) });
			return { chat: id, following: true, id: r.id, title: r.title, ...linked(id, r.title) };
		} },
	{ name: 'get_chat_summary', description: `A short summary of a build chat's conversation from start to end (what ${USER_NAME} asked, what was done or decided, where it stands now, open questions), written by a small model from a condensed transcript: tool calls and their output are left out, long messages clipped, and on long chats some middle messages skipped, so check details that matter. Read-only: nothing is sent to that chat and it is not disturbed, even while it works. Use it to learn what a chat is about or has done; for a specific question answered from the chat's full context without disturbing it use ask_chat, and send with reply: true only when the chat itself should act. Takes a few seconds; asking again while the chat has not changed returns the same summary at once (cached: true). \`focus\` steers it ("what was decided about the schema", "is it merged?").`,
		input: { ...chatProp, focus: { type: 'string', description: 'optional: what the summary should concentrate on' } },
		run: async (a) => {
			const id = chatId(a);
			const r = await api('POST', `/api/sessions/${id}/summary`, { focus: a.focus ? String(a.focus) : '' }, sockPath(), 150_000);
			let state, title; try { const st = (await api('GET', `/api/sessions/${id}`)).status; state = st?.state; title = st?.title; } catch {}
			return { ...linked(id, title || r.title), ...r, ...(state ? { state: { running: 'working', requires_action: 'waiting' }[state] || state } : {}) };
		} },
	{ name: 'ask_chat', description: `Ask ANOTHER build chat a question and get its answer back, without posting into it: a throwaway, read-only copy of that chat (its whole conversation, as last saved) answers and is then discarded, so the chat's transcript, sidebar row and unread mark do not change and it is not disturbed even while it works (a busy chat is asked from its last saved step: busy: true). Use it to pick up an older lane ("what did you decide about X, and why?", "which commit fixed Y?") when get_chat_summary is too coarse; use send only when that chat should DO something. The copy can Read, Grep and Glob files but not change anything or run commands. Costs one turn over that chat's context (Sonnet by default; model: "same" runs it on the chat's own model, needed for a chat whose context is over the 180k cap); takes from a few seconds to a few minutes. Returns { linked, answer, title, state, busy, upTo (when the chat last saved), model, costUsd }.`,
		input: { chat: { type: 'string', description: 'Session id of the chat to ask (from list_chats; not this chat).' }, question: { type: 'string', description: 'the question, at most 4000 characters' }, model: { type: 'string', enum: ['sonnet', 'haiku', 'opus', 'same'], description: 'default sonnet; same = the chat\'s own model' } }, required: ['chat', 'question'],
		run: async (a) => {
			const me = process.env.CLAUDE_CODE_SESSION_ID;
			if (!a.chat || a.chat === 'this') throw new Error('chat: the session id of ANOTHER chat (from list_chats)');
			const id = chatId(a);
			if (id === me) throw new Error('that is this chat; ask yourself');
			if (!String(a.question || '').trim()) throw new Error('question is empty');
			const r = await api('POST', `/api/sessions/${id}/ask-chat`, { question: String(a.question), ...(a.model ? { model: String(a.model) } : {}), ...(UUID.test(me || '') ? { from: me } : {}) }, sockPath(), 300_000);
			return { ...linked(id, r.title), ...r };
		} },
	{ name: 'show_chat', alwaysLoad: true, description: `Move ${USER_S} screen to another build chat: every page showing THIS chat, and the conversation-mode bar or iPhone app talking in it, opens that chat (conversation mode follows), exactly as ${USER_S} spoken "switch to ..." does. Use it when ${USER_NAME} asks to be taken to, shown or switched to a chat ("switch me to the kitchen remodel chat", "pull up the garage door one") instead of saying you cannot move the screen. It sends nothing to that chat.`, input: { chat: { type: 'string', description: 'Session id of the chat to show (from list_chats).' } }, required: ['chat'],
		run: async (a) => { const id = chatId(a), from = process.env.CLAUDE_CODE_SESSION_ID; if (!UUID.test(from || '')) throw new Error('no CLAUDE_CODE_SESSION_ID: only a build chat can move its own screen'); if (id === from) throw new Error('that is this chat; it is already on screen'); return api('POST', '/api/voice/show', { from, id }); } },
	{ name: 'rename_chat', description: 'Set a chat\'s title (kept in its transcript, so it shows in `claude --resume` too).', input: { title: { type: 'string', description: 'the new title' }, ...chatProp }, required: ['title'],
		run: (a) => { if (!String(a.title || '').trim()) throw new Error('title is empty'); return patch(a, { title: String(a.title) }); } },
	{ name: 'set_model', description: 'Switch a chat\'s model (picker value such as "opus", "sonnet", "haiku", "opus[1m]", or a full id). Takes effect on its next turn.', input: { model: { type: 'string', description: 'e.g. opus, sonnet, haiku, opus[1m], or a full model id' }, ...chatProp }, required: ['model'],
		run: (a) => patch(a, { model: String(a.model) }) },
	{ name: 'set_effort', description: 'Set a chat\'s thinking effort (low, medium, high, xhigh, max; what the model supports).', input: { effort: { type: 'string', description: 'low, medium, high, xhigh or max' }, ...chatProp }, required: ['effort'],
		run: (a) => patch(a, { effort: String(a.effort) }) },
	// where a chat compacts its context (lib/compaction.mjs; task board 2026-12-13): read, set, and compact now
	{ name: 'get_compaction', description: 'Where a chat auto-compacts its context: at (its own pick, null = the default), value (in force), dflt (the default from App Settings), running/pending (a running process takes a change at its next message), and context (tokens used, threshold).', input: { ...chatProp },
		run: async (a) => { const id = chatId(a), st = (await api('GET', `/api/sessions/${id}`)).status || {}; return { id, ...st.compact, context: st.context ? { used: st.context.used, threshold: st.context.threshold, max: st.context.max } : null, ...linked(id, st.title) }; } },
	{ name: 'set_compaction', description: 'Set where a chat auto-compacts: at = tokens or "200k" (70k to 967k), "off", "auto" (Claude Code\'s own, ~967k) or "default" (the one default in App Settings). It applies from the chat\'s next message. now: "plain" or "note" compacts after its current turn ("note" keeps a handoff note of open tasks, decisions, followed chats and wake-ups). Compaction loses detail: only when the chat is long or asked.', input: { at: { type: ['string', 'number'], description: 'e.g. 200k, 400000, off, auto, default' }, now: { type: 'string', enum: ['plain', 'note'], description: 'compact after the current turn' }, ...chatProp },
		run: async (a) => { const id = chatId(a); if (a.at == null && !a.now) throw new Error('give at, now, or both'); const out = { id };
			if (a.at != null) { const r = await api('PATCH', `/api/sessions/${id}`, { compactAt: a.at }); Object.assign(out, { compact: r.status?.compact }, linked(id, r.status?.title)); }
			if (a.now) out.compactNow = await api('POST', `/api/sessions/${id}/compact`, { note: a.now === 'note' });
			return out; } },
	{ name: 'pin_chat', description: 'Pin (default) or unpin a chat in build\'s sidebar. A chat filed in one of the sidebar\'s sections stays in that section when pinned (pinned chats come first there); use move_chat with `section` to file it.', input: { pinned: { type: 'boolean', description: 'default true' }, ...chatProp },
		run: async (a) => ({ ...(await patch(a, { pinned: a.pinned !== false })), pinned: a.pinned !== false }) },
	{ name: 'move_chat', description: `Move a chat to another build project (folder) and/or account: the same as Move in the chat's settings sheet. Its whole conversation goes with it (the transcript, its subagent and tool-result side folder, saved file versions on an account change), so it carries on with its history intact in the new place; its title, pin, model and waiting messages stay too. It does NOT move, copy or change any project's memory or files: it starts reading the new project's CLAUDE.md and memory from its next message, and the old project's memory stays where it is. Before copying notes into the new project's memory, or moving or changing files of either project, ask ${USER_NAME} with a question card and wait for their answer. A chat that is working (THIS chat, when it moves itself) moves as soon as its current turn and background work end: finish your reply normally; your next message runs in the new folder, with a note saying it moved. An idle chat moves at once. \`project\`: a name as in the picker (Home, Scratch, or a workspace folder). \`folder\` instead: ANY folder, made if it does not exist, which is how a chat founds a new project: a bare name (or relative path) is a folder in the workspace, \`~/…\` or an absolute path is that folder (a new one is never made straight in the home folder). Only make a new project folder when ${USER_NAME} asked for one. \`cancel: true\` drops a move that has not happened yet. Earlier messages keep naming paths under the old folder; an account change loses the prompt cache. \`section\`: file the chat in one of ${USER_S} own sidebar sections by name ("" takes it out of its section); sections are only sidebar categories (no folder, memory or file changes, and a chat is in one section at most). Given alone, it only files the chat; with project/folder/account it does both.`,
		input: { project: { type: 'string', description: 'where to move it; omit to keep its folder and change only the account' }, folder: { type: 'string', description: 'any folder instead of a picker project: a new or existing workspace folder by name, or a full path; made if missing' }, account: { type: 'string', enum: ['personal', 'work'] }, section: { type: 'string', description: 'a sidebar section by name to file the chat in ("" = out of its section); list_chats shows each chat\'s section' }, cancel: { type: 'boolean', description: 'drop a planned move instead' }, ...chatProp },
		run: async (a) => {
			const id = chatId(a), me = process.env.CLAUDE_CODE_SESSION_ID;
			// this chat moving itself only works when build runs it (a terminal or Remote Control claude would keep its old folder)
			if (id === me && !inBuild()) throw new Error('moving this chat needs it to run inside build (this claude was started elsewhere)');
			let cwd, filed = null;
			if (a.section != null && !a.cancel) { // a sidebar section (lib/sections.mjs): by name, exact, then any case, then a prefix only one has
				const { sections } = await api('GET', '/api/sections'), w = String(a.section).trim(), lw = w.toLowerCase();
				const pre = sections.filter((x) => x.name.toLowerCase().startsWith(lw)), sec = !w ? null : sections.find((x) => x.name === w) || sections.find((x) => x.name.toLowerCase() === lw) || (pre.length === 1 ? pre[0] : null);
				if (w && !sec) throw new Error(pre.length > 1 ? `section "${w}" could be ${pre.map((x) => x.name).join(', ')}: give the full name` : `no section "${w}". Sections: ${sections.map((x) => x.name).join(', ') || `none yet (${USER_NAME} makes them in the sidebar)`}`);
				await api('PATCH', `/api/sessions/${id}`, { section: sec ? sec.id : null }); filed = { section: sec ? sec.name : null };
				if (!a.project && !a.folder && !a.account) return { id, ...filed, next: sec ? `filed in the sidebar section ${sec.name}` : 'taken out of its sidebar section (back under its project)', ...linked(id) };
			}
			if (!a.cancel) {
				if (!a.project && !a.folder && !a.account) throw new Error('say where to: project, folder, account and/or section (or cancel: true)');
				if (a.project && a.folder) throw new Error('give project OR folder, not both');
				if (a.folder) cwd = String(a.folder);
				else if (a.project) {
					const { projects } = await api('GET', '/api/projects');
					cwd = findProject(projects, a.project).path;
				}
			}
			const r = await api('POST', `/api/sessions/${id}/move`, { soon: true, ...(cwd ? { cwd } : {}), ...(a.folder && !a.cancel ? { create: true } : {}), ...(a.account && !a.cancel ? { account: a.account } : {}), ...(a.cancel ? { cancel: true } : {}), ...(UUID.test(me || '') ? { from: me } : {}) });
			const self = id === me;
			const next = r.cancelled ? 'the planned move was dropped' : a.cancel ? 'there was no planned move' : r.pending ? (self ? 'moves when this turn ends: finish your reply; the next message runs in the new folder' : 'that chat is busy; it moves when its current work ends') : r.moved ? 'moved' : 'it is already there';
			return { id, ...(filed || {}), project: r.project, folder: r.cwd, account: r.account, moved: Boolean(r.moved), pending: Boolean(r.pending), ...(r.created ? { created: true } : {}), ...(r.cancelled ? { cancelled: true } : {}), next, ...linked(id) };
		} },
	{ name: 'move_meeting', description: 'File a meeting under a project and/or rename it (the same as Move and Rename on the Meetings page). A meeting is a recorded stretch of a chat in meeting mode, kept with its minutes and transcript in build\'s own data folder; this only changes which project it is listed under and its title (its folder there is renamed). Nothing in any project\'s folder is touched, created or moved, and the chat itself stays where it is. `meeting`: a meeting id (from the meeting folder path in the meeting reminder, or the Meetings page); omit it for THIS chat\'s latest meeting (or the chat given in `chat`). `project`: any plain name (up to 80 characters, no slash, no "..", no leading dot); "unfiled" is the default for Home and Scratch chats. Returns the new title and project plus the previous ones, to undo it.',
		input: { meeting: { type: 'string', description: 'meeting id; omit for this chat\'s latest meeting' }, project: { type: 'string', description: 'the project to file it under' }, title: { type: 'string', description: 'a new title' }, ...chatProp },
		run: async (a) => {
			if (!a.project && !a.title) throw new Error('say what to change: project and/or title');
			let mid = a.meeting ? String(a.meeting) : '';
			if (!mid) { const id = chatId(a); mid = (await api('GET', `/api/meetings?session=${id}&limit=1`)).meetings?.[0]?.mid; if (!mid) throw new Error('this chat has no meeting yet'); }
			const r = await api('POST', `/api/meetings/${encodeURIComponent(mid)}`, { ...(a.project ? { project: String(a.project) } : {}), ...(a.title ? { title: String(a.title) } : {}) });
			return { meeting: mid, title: r.record.title, project: r.record.project, folder: r.record.paths?.folder, previous: r.previous };
		} },
];

/* Unknown arguments are an error, not silently dropped (2026-12-09: list_chats got `query` instead of `q`, ignored it, and the
   agent read the unfiltered list as "no such chat"). The message names the valid ones and suggests a near match. */
const ALIASES = { q: ['query', 'search', 'text', 'term', 'terms', 'keyword', 'keywords', 'find', 'filter', 'title', 'name', 'topic'], chat: ['id', 'chat_id', 'chatid', 'session', 'session_id', 'sessionid'], text: ['message', 'msg', 'body', 'prompt'], limit: ['max', 'count', 'n', 'top'], project: ['folder', 'proj', 'project_name'], to: ['chat', 'target', 'destination', 'dest', 'chat_id', 'session', 'session_id'] };
function editDistance(a, b) {
	const d = Array.from({ length: b.length + 1 }, (_, j) => j);
	for (let i = 1; i <= a.length; i++) { let prev = d[0]; d[0] = i; for (let j = 1; j <= b.length; j++) { const t = d[j]; d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = t; } }
	return d[b.length];
}
export function checkArgs(t, args) {
	const valid = Object.keys(t.input || {}), bad = Object.keys(args).filter((k) => !valid.includes(k));
	const missing = (t.required || []).filter((k) => args[k] === undefined || args[k] === null);
	if (!bad.length && missing.length) throw new Error(`${t.name}: missing ${missing.map((k) => `"${k}"`).join(', ')}. Valid parameters: ${valid.join(', ')}.`);
	if (!bad.length) return;
	const hint = (k) => {
		const l = k.toLowerCase(), alias = valid.find((v) => ALIASES[v]?.includes(l));
		const near = alias || valid.find((v) => v.toLowerCase() === l) || valid.map((v) => [v, editDistance(l, v.toLowerCase())]).filter(([v, n]) => n <= Math.min(2, Math.floor(v.length / 2))).sort((x, y) => x[1] - y[1])[0]?.[0];
		return near ? ` (did you mean ${near}?)` : '';
	};
	throw new Error(`${t.name}: unknown parameter${bad.length > 1 ? 's' : ''} ${bad.map((k) => `"${k}"${hint(k)}`).join(', ')}. Valid parameters: ${valid.join(', ') || 'none'}.`);
}

/* ---------- MCP over stdio (newline-delimited JSON-RPC) ---------- */
export async function handle(msg) {
	const { id, method, params } = msg;
	if (id === undefined) return null; // notification
	const ok = (result) => ({ jsonrpc: '2.0', id, result });
	if (method === 'initialize') return ok({ protocolVersion: params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'build', version: '0.1.0' } });
	if (method === 'ping') return ok({});
	// alwaysLoad: never deferred behind tool search (Claude Code honours _meta anthropic/alwaysLoad per tool): show_chat must be at hand when Ben says "switch to that chat" (2026-12-08 incident: the Concierge refused instead of loading it)
	if (method === 'tools/list') return ok({ tools: TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: { type: 'object', properties: t.input, ...(t.required ? { required: t.required } : {}) }, ...(t.alwaysLoad && { _meta: { 'anthropic/alwaysLoad': true } }) })) });
	if (method === 'tools/call') {
		const t = TOOLS.find((x) => x.name === params?.name);
		if (!t) return { jsonrpc: '2.0', id, error: { code: -32602, message: `unknown tool ${params?.name}` } };
		try { checkArgs(t, params.arguments || {}); return ok({ content: [{ type: 'text', text: JSON.stringify(await t.run(params.arguments || {}), null, 1) }] }); }
		catch (e) { return ok({ isError: true, content: [{ type: 'text', text: e.message }] }); }
	}
	return { jsonrpc: '2.0', id, error: { code: -32601, message: `no method ${method}` } };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	let buf = '';
	process.stdin.setEncoding('utf8');
	process.stdin.on('data', (c) => {
		buf += c; let i;
		while ((i = buf.indexOf('\n')) >= 0) {
			const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
			if (!line) continue;
			let m; try { m = JSON.parse(line); } catch { continue; }
			handle(m).then((r) => r && process.stdout.write(JSON.stringify(r) + '\n'));
		}
	});
}
