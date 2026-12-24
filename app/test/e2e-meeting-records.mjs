// Meeting records (lib/meeting-records.mjs, routes/meetings.mjs) end to end on a throwaway instance: lines posted to a chat in meeting
// mode become records with generated files, the list/detail/search API, rename and move (folder follows, Undo), the 503 when no minutes
// keeper is installed, the panel stream's {t:'meeting'} event, and the move_meeting chat tool over the control socket.
// Usage: eval "$(app/test/instance.sh start MEETING_GAP_MS=5000)"; node app/test/e2e-meeting-records.mjs "$BASE" "$D"; app/test/instance.sh stop "$D"
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { end } from './lib/end.mjs';
const here = path.dirname(fileURLToPath(import.meta.url));
const [base, D] = process.argv.slice(2);
if (!base || !D) { console.error('usage: e2e-meeting-records.mjs <base> <instance dir>'); end(2); }
let failed = 0;
const check = (name, ok, extra = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || !extra ? '' : ` (${extra})`}`); };
const api = async (m, p, b) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json' }, body: b === undefined ? undefined : JSON.stringify(b) }); return { status: r.status, j: await r.json().catch(() => ({})) }; };
const now = Date.now();
const projects = (await api('GET', '/api/projects')).j;
const cwd = projects.projects?.find((p) => p.name === 'Scratch')?.path;
const { j: { id } } = await api('POST', '/api/sessions', cwd ? { cwd } : {});
await api('PATCH', `/api/sessions/${id}`, { meeting: true });
const line = (text, at, who = 'Ana') => api('POST', `/api/meeting/${id}/line`, { who, text, at });
const stream = [];
const ac = new AbortController();
fetch(`${base}/api/meeting/${id}/events`, { signal: ac.signal }).then(async (r) => { const rd = r.body.getReader(); let buf = ''; for (;;) { const { value, done } = await rd.read(); if (done) break; buf += Buffer.from(value); let i; while ((i = buf.indexOf('\n\n')) >= 0) { const m = /^data: (.*)$/m.exec(buf.slice(0, i)); buf = buf.slice(i + 2); if (m) stream.push(JSON.parse(m[1])); } } }).catch(() => {});
const waitFor = async (f, ms = 8000) => { const t0 = Date.now(); for (;;) { const v = await f(); if (v) return v; if (Date.now() - t0 > ms) return null; await new Promise((r) => setTimeout(r, 25)); } };

await line('we should order the hydraulic pumps this week', now - 120_000);
await line('agreed, Ben will send the quote', now - 118_000);
const l1 = await waitFor(async () => { const r = await api('GET', '/api/meetings?session=' + id); return r.j.meetings?.length ? r.j : null; });
check('first line opens a meeting', l1?.meetings.length === 1 && l1.meetings[0].live === true, JSON.stringify(l1));
const m = l1.meetings[0];
check('record: project unfiled (Scratch chat), from/to, speakers', m.project === 'unfiled' && m.from === 0 && m.session === id && m.title, JSON.stringify(m));
check('folder under DATA_DIR/meetings/<project>/<date>-<slug>/', new RegExp(`/data/meetings/unfiled/\\d{4}-\\d{2}-\\d{2}-[a-z0-9-]+$`).test(m.paths.folder), m.paths.folder);
const ev = await waitFor(() => stream.find((e) => e.t === 'meeting' && e.mid === m.mid));
check('the panel stream announces {t:meeting, mid, title, project, paths}', ev && ev.title === m.title && ev.project === 'unfiled' && ev.paths.folder === m.paths.folder, JSON.stringify(stream.filter((e) => e.t === 'meeting')));
const d = await waitFor(async () => { const r = await api('GET', `/api/meetings/${m.mid}`); return r.j.transcript?.length === 2 ? r.j : null; });
check('detail: minutes null, transcript lines with names, paths', d && d.minutes === null && d.transcript[0].who === 'Ana' && d.paths.transcript.endsWith('transcript.md'), JSON.stringify(d));
check('transcript.md written', existsSync(m.paths.transcript) && /\] Ana: we should order the hydraulic pumps/.test(readFileSync(m.paths.transcript, 'utf8')));
check('POST minutes: the keeper answers (200, or 502 when the model is unreachable), not 503', [200, 502].includes((await api('POST', `/api/meetings/${m.mid}/minutes`, {})).status));
check('GET unknown meeting: 404', (await api('GET', '/api/meetings/deadbeef')).status === 404);

// a gap closes it, the next line opens another
await line('a new topic after the break', now - 60_000);
const l2 = await waitFor(async () => { const r = await api('GET', '/api/meetings?session=' + id); return r.j.meetings.length === 2 ? r.j : null; });
check('a gap starts a second meeting; the first is closed', l2 && l2.meetings[1].live === false && l2.meetings[1].to === 2 && l2.meetings[0].from === 2 && l2.meetings[0].live, JSON.stringify(l2?.meetings.map((x) => [x.from, x.to, x.live])));
const closed = l2.meetings[1];
check('list search: transcript text', (await api('GET', '/api/meetings?q=hydraulic')).j.meetings.map((x) => x.mid).join() === closed.mid);
check('list search: no hit', (await api('GET', '/api/meetings?q=zzzz')).j.meetings.length === 0);

// rename and move
const bad = [{ project: '' }, { project: 'a/b' }, { project: '..' }, { project: '.x' }, { project: id }, { project: 'x'.repeat(81) }, { title: ' ' }, {}];
for (const b of bad) check(`400 for ${JSON.stringify(b)}`, (await api('POST', `/api/meetings/${closed.mid}`, b)).status === 400);
const mv = await api('POST', `/api/meetings/${closed.mid}`, { project: 'quartz-engine', title: 'Pump order' });
check('move + rename: record, previous, folder renamed', mv.status === 200 && mv.j.record.project === 'quartz-engine' && mv.j.record.title === 'Pump order' && /quartz-engine\/\d{4}-\d{2}-\d{2}-pump-order$/.test(mv.j.record.paths.folder) && mv.j.previous.project === 'unfiled' && existsSync(mv.j.record.paths.folder) && !existsSync(closed.paths.folder), JSON.stringify(mv.j));
check('project filter', (await api('GET', '/api/meetings?project=quartz-engine')).j.meetings.length === 1 && (await api('GET', '/api/meetings?project=nope')).j.meetings.length === 0);
const undo = await api('POST', `/api/meetings/${closed.mid}`, mv.j.previous);
check('undo with the previous values', undo.j.record.project === 'unfiled' && undo.j.record.title === mv.j.previous.title);

// the chat tool over the control socket
const p = spawn('node', [path.join(here, '../tools/build-mcp.mjs')], { env: { ...process.env, BUILD_CTL_SOCKET: `${D}/ctl.sock`, CLAUDE_CODE_SESSION_ID: id, BUILD_PROGRESS: `${D}/p.jsonl` }, stdio: ['pipe', 'pipe', 'inherit'] });
let buf = '', nid = 0; const waiting = new Map();
p.stdout.on('data', (c) => { buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { const r = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); waiting.get(r.id)?.(r); } });
const rpc = (method, params) => new Promise((res) => { const i = ++nid; waiting.set(i, res); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: i, method, params }) + '\n'); });
const call = async (name, args) => { const r = await rpc('tools/call', { name, arguments: args }); const t = r.result.content[0].text; return { err: Boolean(r.result.isError), v: r.result.isError ? t : JSON.parse(t) }; };
try {
	await rpc('initialize', {});
	check('move_meeting is listed', (await rpc('tools/list')).result.tools.some((t) => t.name === 'move_meeting'));
	const t1 = await call('move_meeting', { project: 'acme' }); // default: this chat's latest = the open one
	check('default meeting = the chat\'s latest (the open one)', !t1.err && t1.v.meeting === l2.meetings[0].mid && t1.v.project === 'acme', JSON.stringify(t1.v));
	const t2 = await call('move_meeting', { meeting: closed.mid, title: 'By id' });
	check('by id: title', !t2.err && t2.v.title === 'By id' && t2.v.previous.title, JSON.stringify(t2.v));
	check('same validation', (await call('move_meeting', { project: 'a/b' })).err && (await call('move_meeting', {})).err);
	const ev2 = await waitFor(() => stream.find((e) => e.t === 'meeting' && e.project === 'acme'));
	check('the move reached the panel stream', Boolean(ev2), JSON.stringify(stream.filter((e) => e.t === 'meeting').slice(-2)));
} finally { p.kill(); ac.abort(); }
console.log(failed ? `${failed} FAILED` : 'all ok');
end(failed ? 1 : 0);
