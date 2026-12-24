// The activity panel (what runs under this session: background commands, subagents, workflows, build-progress bars, wake-up rows),
// the /context breakdown, the subagent sheet and the task output sheet (Ben, 2026-11-16 and 11-17). Moved verbatim out of app.js
// (Stage 5 of the architecture roadmap) like cards.js: pure helpers come from core.js, the app-level pieces it needs are handed in
// by app.js (ctx). `R` and `sheetGen` are `let`s that app.js reassigns, so they are read through `app` (accessors), never copied.
import { h, $, api, fail, smooth } from '/js/core.js';
import { iconSvg } from '/js/icons.js';
import { rel } from '/js/wake-marks.js';
/* The context meter (task board, 2026-12-13; lib/compaction.mjs): how much of the chat's auto-compact point is used, coloured as the usage
   bars' pace (js/usage-pace.js heat: muted → warn → orange → bad, mixed in CSS so both themes follow): calm under 60 %, blending to amber by
   75 %, orange by 90 %, red from 100 %. No point known (auto-compact off, or before the first reply since the change): the window's share. Pure. */
export const ctxTok = (n) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n));
export function ctxGauge(c) {
	if (!c || c.used == null) return null;
	const point = c.auto !== false && c.threshold ? c.threshold : null, of = point || c.max || 0, pct = of ? Math.round((100 * c.used) / of) : c.percent ?? 0;
	const t = (a, b) => Math.max(0, Math.min(1, (pct - a) / (b - a))), mix = (a, b, x) => `color-mix(in oklab, ${b} ${Math.round(x * 100)}%, ${a})`, OR = 'color-mix(in oklab, var(--warn), var(--bad))';
	const level = pct < 60 ? 'calm' : pct < 75 ? 'amber' : pct < 90 ? 'orange' : 'red';
	const color = level === 'calm' ? null : level === 'amber' ? mix('var(--muted)', 'var(--warn)', t(60, 75)) : level === 'orange' ? mix('var(--warn)', OR, t(75, 90)) : pct < 100 ? mix(OR, 'var(--bad)', t(90, 100)) : 'var(--bad)';
	const words = point ? `${ctxTok(c.used)} of ${ctxTok(point)} before auto-compact (${pct}%)` : `${ctxTok(c.used)} of ${ctxTok(c.max || 0)} context (${pct}%)${c.auto === false ? ', auto-compact off' : ''}`;
	return { pct, level, color, words, point };
}
/* The context figures as the chat's setting has them (Ben, 2026-12-14: "auto compact ring should be representative of that chat's setting").
   c.threshold / c.max are what the last process measured, under the setting c.for; a chat asleep, or with a change waiting for its next
   message, still has those. When the setting (st.compact.value) differs, the point and window come from the setting: tokens → that point
   (window +33k), auto → Claude Code's own (1M window, 967k), off → none; capped by the model's window when the last measurement showed it
   smaller than asked (a 200k model). Pure; the CLI's own figures take over again after the next turn. */
export function ctxFor(c, comp) {
	if (!c || !comp || comp.value == null || c.for === String(comp.value)) return c;
	const R = 33_000, M = 1_000_000, win = (v) => (v === 'auto' || v === 'off' ? M : Math.min(M, Math.max(100_000, Number(v) + R)));
	const asked = c.for != null ? win(c.for) : null, cap = asked && c.max && c.max < asked ? c.max : M;
	if (comp.value === 'off') return { ...c, max: cap, threshold: null, auto: false, percent: Math.round((100 * c.used) / cap) };
	const max = Math.min(cap, win(comp.value));
	return { ...c, max, threshold: max - R, auto: true, percent: Math.round((100 * c.used) / max) };
}
// a context category's colour (the chat sheet's bar and js/ctx-card.js)
export const CTX_COLOR = { system_prompt: 'var(--k-other)', system_tools: 'var(--k-read)', system_tools_deferred: 'var(--k-read)', mcp_tools: 'var(--k-search)', mcp_tools_deferred: 'var(--k-search)', mcp_instructions: 'color-mix(in srgb, var(--k-search) 65%, var(--bg))', custom_agents: 'var(--k-web)', memory_files: 'var(--k-edit)', skills: 'var(--k-agent)', messages: 'var(--accent)', autocompact_buffer: 'var(--line)', compact_buffer: 'var(--line)' };
export function initActivity(ctx) {
const { app, md, describe, railEl, setDetail, openSheet, closeSheet } = ctx;
/* ---------- activity panel: what is running under this session (Ben, 2026-11-16) ---------- */
const TASK_KIND = { local_bash: 'Command', local_agent: 'Subagent', remote_agent: 'Cloud agent', local_workflow: 'Workflow', monitor_mcp: 'Monitor', monitor: 'Monitor', dream: 'Memory' };
const fmtDur = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`; };
const taskAge = (since) => fmtDur(Date.now() - since);
/* A workflow's agents, folded under its row (Ben, 2026-11-27: "keep it folded by default, but be able to be opened"). The server
   (lib/workflow-watch.mjs) puts { run, phases, agents, more } on the task; the open state is kept per browser per run. Labels come from scripts: text nodes only. */
const wfOpen = (run) => localStorage.getItem(`wf-open:${run}`) === '1';
function workflowDetail(st, t) {
	const w = t.workflow, phases = (w.phases || []).filter((p) => p.title || w.phases.length > 1).map((p) => {
		const bits = [`${p.done}/${p.total} done`, p.running ? `${p.running} running` : null, p.failed ? `${p.failed} failed` : null].filter(Boolean).join(' · ');
		return h('div', { class: 'wfph' }, h('b', null, p.title || 'Agents'), h('span', null, bits));
	});
	const agents = (w.agents || []).map((a) => {
		const icon = a.state === 'running' ? h('span', { class: 'tspin', 'aria-label': 'running' }) : a.state === 'failed' ? h('span', { class: 'wfi bad', 'aria-label': 'failed' }, '✕') : h('span', { class: 'wfi ok', 'aria-label': 'done' }, '✓');
		const time = a.state === 'running' ? (a.startedAt ? h('span', { class: 'tel', 'data-since': a.startedAt }, taskAge(a.startedAt)) : null) : a.startedAt && a.endedAt ? h('span', { class: 'wft' }, fmtDur(a.endedAt - a.startedAt)) : null;
		const l2 = [a.phase || null, a.lastTool ? `using ${a.lastTool}` : null].filter(Boolean).join(' · ');
		return h('button', { class: 'wfa ' + a.state, type: 'button', disabled: a.id ? null : true, title: 'Open this agent\'s chat',
			onclick: () => subagentSheet(st.id, { id: a.id, description: a.label, run: w.run }) },
			h('span', { class: 'wfl1' }, icon, h('span', { class: 'wfn' }, a.label), time),
			h('span', { class: 'wfl2' }, l2, a.quietMin >= 10 ? [l2 ? ' · ' : '', h('span', { class: 'wfq' }, `quiet ${a.quietMin} min`)] : null));
	});
	return h('div', { class: 'wfd' }, phases, agents, w.more ? h('div', { class: 'wfmore' }, [w.moreRunning ? `+${w.moreRunning} more running` : null, w.moreFinished ? `+${w.moreFinished} more finished` : null].filter(Boolean).join(' · ') || `+${w.more} more`) : null);
}
function paintTasks(st) {
	// a foreground command is already a step in the chat: only background work and subagents (also a subagent's own commands) get a row
	const box = $('bgbar'), tasks = (st.tasks || []).filter((t) => t.background || (t.type && t.type !== 'local_bash'));
	// progress bars reported by running commands through `build-progress` (Ben, 2026-11-16; server: ChatManager.pollProgress)
	const bars = (st.progress || []).map((b) => {
		const pct = b.frac != null ? Math.round(b.frac * 100) : null, num = (x) => (x >= 10000 ? `${(x / 1000).toFixed(x >= 100000 ? 0 : 1)}k` : String(Math.round(x * 10) / 10));
		const eta = b.eta != null ? (b.eta >= 3600 ? `${Math.floor(b.eta / 3600)} h ${Math.round((b.eta % 3600) / 60)} min left` : b.eta >= 90 ? `${Math.round(b.eta / 60)} min left` : `${Math.max(1, b.eta)} s left`) : null;
		const bits = [b.total ? `${num(b.n || 0)} / ${num(b.total)}` : b.n != null ? num(b.n) : null, pct != null ? `${pct}%` : null, b.done ? (b.ok ? 'done' : 'failed') : eta].filter(Boolean).join(' · ');
		return h('div', { class: 'prow' + (b.done ? (b.ok ? ' ok' : ' bad') : '') + (pct == null ? ' unknown' : ''), role: 'progressbar', 'aria-label': b.label || 'Progress', 'aria-valuemin': '0', 'aria-valuemax': '100', ...(pct != null ? { 'aria-valuenow': String(pct) } : {}) },
			h('div', { class: 'pl1' }, h('span', { class: 'pname' }, b.label || (b.id === 'main' ? 'Progress' : b.id)), h('span', { class: 'pnum' }, bits)),
			h('div', { class: 'ptrack' }, h('i', { style: (pct != null ? `width:${pct}%;` : '') + `--sd:-${Math.round(performance.now() % 2200)}ms` }))); // --sd: Shine's sheen keeps time across redraws
	});
	// wake-ups waiting for this chat (lib/wakes.mjs): one row each, shown even when nothing runs. "by 14:05", with the date when it is not today
	const wakeBy = (ms) => { if (!ms) return ''; const d = new Date(ms), t = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); return `by ${d.toDateString() === new Date().toDateString() ? '' : d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' '}${t}`; };
	// the server's "in 7 min" is the delay as it was set; counted down here from `due` instead, and kept ticking below
	const wakeText = (w) => { const m = /^in \d+(?:\.\d+)? (?:s|min|h|days)\b/.exec(w.label || ''); return m && w.due ? [h('span', { class: 'wrel', 'data-due': String(w.due) }, rel(w.due)), w.label.slice(m[0].length)] : [w.label]; };
	const wakes = (st.wakes || []).map((w) => h('div', { class: 'wrow' },
		h('span', { class: 'wlab' }, h('b', { html: iconSvg('clock', 14) }, 'Wakes'), ' ', ...wakeText(w)), h('span', { class: 'wdue' }, wakeBy(w.due)),
		h('button', { class: 'wx', type: 'button', 'aria-label': `Cancel wake-up ${w.id}`, title: 'Cancel this wake-up', onclick: async (e) => { const b = e.currentTarget; b.disabled = true; try { await api('DELETE', `/api/sessions/${st.id}/wakes/${w.id}`); } catch { b.disabled = false; } } }, h('span', { class: 'ico', html: iconSvg('close', 14) }))));
	box.hidden = !tasks.length && !bars.length && !wakes.length;
	if (!tasks.length && !bars.length && !wakes.length) { box.replaceChildren(); return; }
	// the header folds the panel to one line (Ben, 2026-11-17: "a way to collapse the ongoing tasks card"); kept per browser
	const folded = localStorage.getItem('tasks-folded') === '1';
	box.classList.toggle('folded', folded);
	const bg = tasks.filter((t) => t.background).length, b0 = (st.progress || [])[0];
	const barNote = b0 ? `${b0.label || 'Progress'}${b0.frac != null ? ` ${Math.round(b0.frac * 100)}%` : ''}${bars.length > 1 ? ` (+${bars.length - 1})` : ''}` : '';
	const note = folded ? [tasks.length ? barNote : '', !tasks.length && bars.length > 1 ? `${bars.length} bars` : ''].filter(Boolean).join(' · ')
		: bg ? `chat stays awake until ${bg === 1 ? 'the background task finishes' : `the ${bg} background tasks finish`}` : '';
	const title = tasks.length ? `${tasks.length} running` : !bars.length ? `${wakes.length} wake-up${wakes.length === 1 ? '' : 's'}` : folded ? barNote || 'Progress' : bars.length === 1 ? 'Progress' : `${bars.length} progress bars`;
	const head = h('button', { class: 'thead', type: 'button', 'aria-expanded': String(!folded), title: folded ? 'Show the running tasks' : 'Fold this panel to one line',
		onclick: () => { localStorage.setItem('tasks-folded', folded ? '0' : '1'); paintTasks(st); $('bgbar').querySelector('.thead')?.focus(); } },
		tasks.length || bars.length ? h('span', { class: 'tspin' }) : h('span', { class: 'tclock', 'aria-hidden': 'true', html: iconSvg('clock', 14) }), h('b', null, title), h('span', { class: 'tnote' }, note ? ` · ${note}` : ''),
		h('span', { class: 'tchev', 'aria-hidden': 'true' }, folded ? '▸' : '▾'),
		folded && b0?.frac != null ? h('i', { class: 'tmini', style: `width:${Math.round(b0.frac * 100)}%` }) : null);
	if (folded) { box.replaceChildren(head); return; }
	const wlist = wakes.length ? h('div', { class: 'wlist' }, wakes) : null;
	if (!tasks.length) { box.replaceChildren(...[head, bars.length ? h('div', { class: 'plist' }, bars) : null, wlist].filter(Boolean)); return; } // (replaceChildren would write a null as the text "null")
	const rows = tasks.map((t) => {
		const kind = (t.agent && t.agent !== 'general-purpose' ? t.agent : TASK_KIND[t.type] || t.type || 'Task') + (t.background ? '' : ' (foreground)');
		const doing = t.summary || (t.lastTool ? `using ${t.lastTool}` : t.type === 'local_bash' ? 'running' : 'starting');
		const stats = [t.toolUses ? `${t.toolUses} tool use${t.toolUses === 1 ? '' : 's'}` : null, t.tokens ? `${t.tokens >= 1000 ? (t.tokens / 1000).toFixed(1) + 'k' : t.tokens} tokens` : null].filter(Boolean).join(' · ');
		const step = t.toolUseId && app.R?.steps.get(t.toolUseId);
		const isAgent = t.type === 'local_agent' || Boolean(t.agent);
		const wf = t.type === 'local_workflow' && t.workflow && typeof t.workflow === 'object' && t.workflow.run ? t.workflow : null, wopen = wf && wfOpen(wf.run);
		const toggleWf = (sel) => { localStorage.setItem(`wf-open:${wf.run}`, wopen ? '0' : '1'); paintTasks(st); $('bgbar').querySelector(`${sel}[data-run="${wf.run}"]`)?.focus(); }; // the whole row folds and unfolds its agents (Ben, 2026-11-30)
		const open = () => { if (wf) toggleWf('.tmain'); else if (isAgent) subagentSheet(st.id, t); else if (t.hasOutput) taskOutputSheet(st.id, t); else if (step) { if (step.detail.hidden) setDetail(step, true); step.el.scrollIntoView({ block: 'center', behavior: smooth() }); } };
		const trow = h('div', { class: 'trow' + (wf || isAgent || t.hasOutput || step ? ' tap' : ''), title: isAgent ? 'Open its chat' : '' },
			h('button', { class: 'tmain', type: 'button', onclick: open, disabled: !(wf || isAgent || t.hasOutput || step), 'aria-expanded': wf ? String(Boolean(wopen)) : null, 'data-run': wf ? wf.run : null, title: wf ? (wopen ? 'Fold the agents' : 'Show the agents') : null },
				h('span', { class: 'tl1' }, h('span', { class: 'tkind' }, kind), h('span', { class: 'tname' }, t.description || 'Untitled'), h('span', { class: 'tel', 'data-since': t.since }, taskAge(t.since))),
				h('span', { class: 'tl2' }, doing + (stats ? ` · ${stats}` : ''))),
			h('button', { class: 'tstop', type: 'button', 'aria-label': `Stop ${t.description || 'task'}`, title: 'Stop', onclick: async (e) => { e.target.disabled = true; await api('POST', `/api/sessions/${st.id}/stop-task`, { taskId: t.id }).catch(fail); } }, '■'));
		if (!wf) return trow;
		const tog = h('button', { class: 'twfx', type: 'button', 'aria-expanded': String(Boolean(wopen)), 'aria-label': `${wopen ? 'Hide' : 'Show'} the agents of this workflow`, title: wopen ? 'Fold the agents' : 'Show the agents',
			onclick: () => toggleWf('.twfx'), 'data-run': wf.run }, wopen ? '▾' : '▸');
		trow.insertBefore(tog, trow.lastChild);
		return h('div', { class: 'twf' }, trow, wopen ? workflowDetail(st, t) : null);
	});
	// the open list keeps its place across status frames (a workflow repaints every 1-3 s), but only for the same chat and the same open runs:
	// openSession leaves the old .tlist in place until the new chat paints, so its scroll must not carry over
	const scrollKey = `${st.id}|${tasks.map((t) => t.workflow?.run).filter((r) => r && wfOpen(r)).join(',')}`;
	const old = box.querySelector('.tlist'), keepTop = old && old.dataset.key === scrollKey ? old.scrollTop || 0 : 0;
	const tlist = h('div', { class: 'tlist' + (rows.some((r) => r.querySelector?.('.wfd')) ? ' hasd' : ''), 'data-key': scrollKey }, rows);
	box.replaceChildren(...[head, bars.length ? h('div', { class: 'plist' }, bars) : null, wlist, tlist].filter(Boolean));
	if (keepTop) tlist.scrollTop = keepTop;
}
// the elapsed times tick on their own between status frames
setInterval(() => { if ($('bgbar').hidden) return; for (const el of $('bgbar').querySelectorAll('.tel')) el.textContent = taskAge(Number(el.dataset.since)); for (const el of $('bgbar').querySelectorAll('.wrel')) el.textContent = rel(Number(el.dataset.due)); }, 1000);

/* ---------- context: the bar, and an expandable /context breakdown (Ben, 2026-11-16) ---------- */
const kTok = (n) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n));
function contextView(c0, comp) { // comp: the chat's compact status, so the figures follow its setting (ctxFor)
	const c = ctxFor(c0, comp);
	const cats = (c.categories || []).filter((x) => x.kind !== 'free' && x.kind !== 'deferred');
	const color = (x) => CTX_COLOR[x.id] || 'var(--muted)';
	// the bar: one segment per category when the breakdown is known, else the plain fill
	const bar = h('div', { class: 'bar ctxbar' }, cats.length ? cats.map((x) => h('i', { style: `width:${(100 * x.tokens / c.max).toFixed(2)}%;background:${color(x)}`, title: `${x.name}: ${kTok(x.tokens)}` })) : h('i', { style: `width:${c.percent}%` }));
	const g = ctxGauge(c), sub = h('div', { class: 'sub' }, g.point ? `${g.words} · window ${kTok(c.max)}` : g.words);
	if (!c.categories?.length) return [bar, sub];
	// deferred tools are not in the context until used: shown greyed, without a share of the window
	const row = (sw, name, tokens, dim) => h('div', { class: 'ctxrow' + (dim ? ' dim' : '') }, sw, h('span', { class: 'cn' }, name), h('span', { class: 'ct' }, kTok(tokens)), h('span', { class: 'cp' }, dim ? 'on use' : `${(100 * tokens / c.max).toFixed(1)}%`));
	const list = (title, items) => (items?.length ? [h('div', { class: 'ctxh' }, title), items.map((x) => row(h('span', { class: 'sw none' }), x.label, x.tokens))] : null);
	const home = (p) => String(p).replace(/^\/home\/[^/]+/, '~');
	return [bar, sub, h('details', { class: 'ctxd' }, h('summary', null, 'Details'),
		c.categories.map((x) => row(h('span', { class: 'sw', style: `background:${x.kind === 'free' || x.kind === 'deferred' ? 'transparent' : color(x)}` }), x.name, x.tokens, x.kind === 'deferred')),
		list('Memory files', c.memory?.map((f) => ({ label: home(f.path), tokens: f.tokens }))),
		list('MCP tools', c.mcp?.map((t) => ({ label: `${t.server} · ${t.name}`, tokens: t.tokens }))))];
}

/* ---------- a subagent's own conversation, read-only (Ben, 2026-11-16) ----------
   Its transcript (<session>/subagents/agent-<id>.jsonl) through POST /subagent; refreshed every 3 s while it runs. */
function subagentSheet(sessionId, t) {
	const log = h('div', { class: 'sublog' }), state = h('div', { class: 'sub' }, 'Loading…');
	// Message it (Ben, 2026-11-16: "can we also enable messaging it directly?"). Claude Code gives a page no line to a subagent,
	// only its parent has one (the SendMessage tool), so the words go to the parent with an instruction to pass them on unchanged.
	const say = h('textarea', { class: 'field subsay', rows: '2', placeholder: 'Message this subagent (⌘↵ to send)', 'aria-label': 'Message this subagent' });
	const sayBtn = h('button', { class: 'btn sm go', type: 'button' }, 'Send'), sayNote = h('div', { class: 'fontnote' }, 'Goes through the main chat, which passes it on to the subagent.');
	const sendSay = async () => {
		const text = say.value.trim(); if (!text) return;
		sayBtn.disabled = true;
		try {
			await api('POST', `/api/sessions/${sessionId}/messages`, { text: `Pass this message on to your running subagent "${t.description || t.id}" (agent id ${t.id}) with the SendMessage tool, word for word, then carry on with what you were doing. Do not answer it yourself and do not change it.\n\nMessage for the subagent:\n${text}`, when: 'now' });
			say.value = ''; sayNote.textContent = 'Sent to the main chat to pass on. Its reply shows up in the transcript above.';
		} catch (e) { sayNote.textContent = e.message || 'Could not send.'; }
		sayBtn.disabled = false;
	};
	sayBtn.addEventListener('click', sendSay);
	say.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); e.stopPropagation(); sendSay(); } });
	const sayBox = h('div', { class: 'subsaybox', hidden: true }, h('div', { class: 'fontrow' }, say, sayBtn), sayNote);
	const taskBox = h('details', { class: 'subtask', hidden: true });
	openSheet(h('div', { class: 'subview' }, h('h2', null, t.description || 'Subagent'), state, taskBox, log, sayBox));
	let shown = -1; const gen = app.sheetGen, gone = () => !log.isConnected || $('sheet').hidden || app.sheetGen !== gen; // closeSheet() only hides the sheet (architecture review, 2026-11-25)
	const load = async () => {
		if (gone()) return; // the sheet was closed
		let r; try { r = await api('POST', `/api/sessions/${sessionId}/subagent`, { agentId: t.id, ...(t.run ? { run: t.run } : {}) }); } catch (e) { state.textContent = e.message; setTimeout(load, 8000); return; }
		if (gone()) return;
		state.textContent = r.running ? 'Running · updates every few seconds' : r.events.length ? 'Finished' : 'No transcript for this subagent yet.';
		sayBox.hidden = !r.running || Boolean(t.run); // a workflow's agent has no line from the parent chat
		if (r.events.length !== shown) {
			const firstLoad = shown < 0; shown = r.events.length;
			const atEnd = firstLoad || log.scrollTop + log.clientHeight >= log.scrollHeight - 40;
			const openIds = new Set([...log.querySelectorAll('details.substep[open]')].map((el) => el.dataset.id));
			const results = new Map(r.events.filter((e) => e.t === 'tool_result').map((e) => [e.id, e]));
			let first = true; const out = [];
			for (const ev of r.events) {
				if (ev.t === 'user' && ev.text) {
					// the task it was given stays pinned above the scrolling transcript (Ben, 2026-11-16): two lines, tap to read it all
					if (first) { if (taskBox.dataset.t !== ev.text) { taskBox.dataset.t = ev.text; taskBox.replaceChildren(h('summary', null, h('span', { class: 'lbl' }, 'Task'), h('span', { class: 'tprev' }, ev.text.replace(/\s+/g, ' ').slice(0, 300))), h('div', { class: 'subtext' }, ev.text)); taskBox.hidden = false; } }
					else out.push(h('div', { class: 'subu' }, h('div', { class: 'lbl' }, 'Message'), h('div', { class: 'subtext' }, ev.text)));
					first = false;
				}
				else if (ev.t === 'assistant') for (const b of ev.blocks || []) {
					if (b.type === 'text' && b.text?.trim()) out.push(md(b.text));
					// its chain of thought, in full (Ben, 2026-11-16: "i just see tool runs and the initial prompt")
					else if (b.type === 'thinking' && b.text?.trim()) out.push(h('div', { class: 'subthink' }, railEl('Fold this thought'), h('div', { class: 'lbl', role: 'button', tabindex: '0', 'aria-expanded': 'false', onclick: (e) => e.currentTarget.parentElement.classList.remove('folded'), onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.currentTarget.click(); } } }, 'Thinking'), h('div', { class: 'subtext' }, b.text.trim())));
					else if (b.type === 'tool_use') {
						const d = describe(b.name, b.input || {}), res = results.get(b.id);
						out.push(h('details', { class: 'substep' + (res?.isError ? ' err' : '') + (res ? '' : ' running'), 'data-id': b.id || '', open: openIds.has(b.id || '') && openIds.size ? true : null },
							h('summary', null, h('span', { class: 'sl' }, res ? d.done || b.name : d.run || b.name, d.obj ? [' ', d.obj.code ? h('code', null, d.obj.code) : d.obj] : null)),
							h('pre', { class: 'outpre' }, [b.input?.command || b.input?.file_path || b.input?.pattern || b.input?.url || '', res?.text ? `\n\n${res.text}` : res ? '' : '\n\n(running)'].join('').trim() || '(no output)')));
					}
				}
			}
			const folded = new Set([...log.querySelectorAll(':scope > .subthink')].flatMap((el, i) => (el.classList.contains('folded') ? [i] : [])));
			log.replaceChildren(...out);
			if (folded.size) log.querySelectorAll(':scope > .subthink').forEach((el, i) => { if (folded.has(i)) el.classList.add('folded'); });
			if (atEnd) log.scrollTop = log.scrollHeight;
		}
		if (r.running) setTimeout(load, 3000);
	};
	load();
}

// The output of a background command, with a small model's read of how it is going above it (Ben, 2026-12-16: "show a Haiku-written
// summary of its status in addition to the raw output ... label it as an AI summary"; lib/task-summary.mjs). While the sheet is open
// and the task runs, the output is re-read every 4 s; the summary is asked for again when the output changed (or a minute passed): the
// server answers from its cache when nothing moved, paces its model calls and says when to ask again (`retryInMs`). Nothing while closed.
const SUM_STATE = { progressing: ['Progressing', 'r-low'], waiting: ['Waiting', 'r-medium'], stuck: ['Looks stuck', 'r-high'], finished: ['Finished', 'r-low'], failed: ['Failed', 'r-high'], unclear: ['Unclear', 'r-none'] };
const ago = (at) => { const s = Math.round((Date.now() - at) / 1000); return s < 10 ? 'just now' : s < 60 ? `${s} s ago` : `${Math.round(s / 60)} min ago`; };
function sumBox() {
	const badge = h('span', { class: 'ana-risk', hidden: true }), body = h('div', { class: 'ana-b pending' }, 'Summarising…');
	const el = h('div', { class: 'ana tsum', role: 'group', 'aria-label': 'AI summary', 'aria-live': 'polite' }, h('div', { class: 'ana-h' }, h('span', null, 'AI summary'), badge), body);
	return Object.assign(el, { _badge: badge, _body: body, _had: false });
}
function paintSum(el, r) {
	const s = r.summary;
	if (!s) { if (!el._had) { el._body.className = 'ana-b pending'; el._body.textContent = r.error || 'Summary unavailable'; } return; }
	el._had = true;
	const [label, cls] = SUM_STATE[s.state] || SUM_STATE.unclear;
	el._badge.hidden = false; el._badge.className = `ana-risk ${cls}`; el._badge.textContent = label;
	const row = (k, v) => (v ? h('div', { class: 'ana-row' }, h('b', null, k), ' ', v) : null);
	const who = /haiku/i.test(r.model || 'haiku') ? 'Haiku' : r.model;
	el._body.className = 'ana-b';
	el._body.replaceChildren(...[h('div', { class: 'ana-sum' }, s.doing), row('Waiting on:', s.waitingOn), s.state === 'finished' || s.state === 'failed' ? null : row('Time left:', s.eta),
		h('div', { class: 'ana-foot' }, `Written by ${who} from the command and its last output, ${ago(r.at)}. It can be wrong.${r.behind ? ' Updating…' : ''}`)].filter(Boolean));
}

async function taskOutputSheet(sessionId, t) {
	const pre = h('pre', { class: 'outpre' }, 'Loading'), sum = sumBox();
	openSheet(h('div', null, h('h2', null, t.description || 'Background task'), sum, pre, h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', onclick: () => load(true) }, 'Refresh'), h('button', { class: 'btn', type: 'button', onclick: closeSheet }, 'Close'))));
	const gen = app.sheetGen, gone = () => !pre.isConnected || $('sheet').hidden || app.sheetGen !== gen; // closeSheet() only hides the sheet
	let shown = null, sumFor = null, sumAt = 0, sumHold = 0, sumFails = 0, sumBusy = false, sumOff = false, sumTimer = 0, poll = 0;
	const askSum = async () => {
		if (sumOff || sumBusy || gone()) return;
		sumBusy = true; clearTimeout(sumTimer); const asked = shown; sumAt = Date.now();
		try {
			const r = await api('POST', `/api/sessions/${sessionId}/task-summary`, { taskId: t.id }); if (gone()) return;
			if (r.off) { sumOff = true; sum.hidden = true; return; }
			sumFor = asked; paintSum(sum, r);
			sumFails = r.error ? sumFails + 1 : 0; const wait = (r.retryInMs || 15_000) * (r.error ? 2 ** sumFails : 1); sumHold = Date.now() + wait; // the server makes one call per 15 s per task at most: no point asking sooner; failing: back off
			if (r.retryInMs && (r.behind || !r.summary) && sumFails < 3) sumTimer = setTimeout(() => { sumFor = null; askSum(); }, wait + 250); // stop after 3 failures (Refresh asks again)
		} catch { sumFails++; sumHold = Date.now() + 15_000 * 2 ** sumFails; if (!gone()) paintSum(sum, { error: 'Summary unavailable' }); } finally { sumBusy = false; }
	};
	const load = async (force) => {
		clearTimeout(poll); if (gone()) return; let running = false;
		try {
			const r = await api('POST', `/api/sessions/${sessionId}/task-output`, { taskId: t.id }); if (gone()) return;
			running = Boolean(r.running);
			const text = r.text || '(nothing printed yet)';
			if (text !== shown) { const atEnd = shown == null || pre.scrollHeight - pre.scrollTop - pre.clientHeight < 40; pre.textContent = text; shown = text; if (atEnd) pre.scrollTop = pre.scrollHeight; }
		} catch (e) { if (gone()) return; pre.textContent = e.message; shown = null; }
		const want = shown !== sumFor || (running && Date.now() - sumAt > 60_000);
		if (force === true) askSum();
		else if (want && sumFails < 3) { if (Date.now() >= sumHold) askSum(); else if (!sumBusy) { clearTimeout(sumTimer); sumTimer = setTimeout(askSum, sumHold - Date.now() + 50); } } // held: ask when the hold ends (a task that just ended still gets its last summary)
		if (running) poll = setTimeout(load, 4000);
	};
	load();
}

return { paintTasks, contextView, subagentSheet, taskOutputSheet };
}
