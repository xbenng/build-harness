// Scheduled-jobs view of the page (#/jobs): the JB state, its painters and the job sheet. Moved verbatim out of app.js as the first
// ES module; the pure helpers come from core.js and the app-level pieces it needs are handed in by app.js (ctx) so there is no import cycle, and it hands back what app.js calls.
import { cardKeys } from '/js/tabkeys.js';
let JM = null; const jobsMachine = () => (JM ? Promise.resolve(JM) : import('/js/jobs-machine.js').then((m) => (JM = m))); // the "Runs on" picker (#51): loaded when a job sheet opens, not at boot (one request less on every page load)
import { emptyState, h, $, api, toast, fail, ago, trunc, lsGet, lsSet } from '/js/core.js';
export function initJobs(ctx) {
const { openSheet, closeSheet, S, $app, $input, go, md, syncViewSel, saveDraft, loadSessions, openViewer } = ctx;
/* ---------- scheduled jobs (Ben, 2026-11-17: "schedule job management (build harness and cjob)"; server: lib/jobs.mjs) ----------
   #/jobs replaces the chat pane like the board. cjob owns the jobs (workspace/jobs/<name>/job.toml, `cjob sync`, the cjob@ units);
   this page lists them with their last runs, opens a job's sheet (facts, next times, runs, live log, prompt/command) and acts
   through the server: run now, stop, pause/resume, edit job.toml (checked by cjob's own validator before it is written),
   a new job from a template, or "Ask Claude", which opens a chat in the jobs folder with the request in the message box. */
const JB = { on: false, data: { jobs: [], week: {} }, filter: lsGet('jobs-filter') || 'all', timer: 0, tick: 0, last: null, open: null, follow: 0 };
const JB_FILTERS = [['all', 'All'], ['bad', 'Failing'], ['claude', 'Claude'], ['off', 'Paused']];
const jbSoon = () => { clearTimeout(JB.timer); JB.timer = setTimeout(loadJobs, 200); };
async function loadJobs() {
	let d; try { d = await api('GET', '/api/jobs'); } catch { return; }
	if (!Array.isArray(d?.jobs)) return; // an answer with no list (a test stub without /api/jobs; app.js asks 1.5 s after boot): keep what is shown
	JB.data = d;
	const bad = JB.data.jobs.filter((j) => j.status === 'failed' || j.status === 'unsynced').length, n = $('jobs-n'); n.hidden = !bad; n.textContent = bad || '';
	if (JB.on) paintJobs();
	if (JB.open && !$('sheet').hidden && JB.open.sheet?.isConnected && JB.open.tab === 'runs') JB.open.refresh(); // never under an edit or a followed log
}
function showJobs(on) {
	if (on === JB.on) return; JB.on = on;
	$('jobs').hidden = !on; $app.classList.toggle('jobsing', on); $('open-jobs').classList.toggle('on', on); syncViewSel();
	if (on) { JB.last = S.current || JB.last; $app.classList.remove('drawer-open'); loadJobs(); paintJobs(); JB.tick = setInterval(() => JB.on && paintJobs(), 30_000); }
	else clearInterval(JB.tick);
}
const jobsBack = () => go(JB.last ? `#/s/${JB.last}` : '#/');
const jbAct = (name, action, b = {}) => api('POST', `/api/jobs/${name}/${action}`, b);
// "in 12m", "in 3h", "Tue 18:00"
function soon(ts) {
	if (!ts) return null; const s = (ts - Date.now()) / 1000;
	if (s < 60) return 'in <1m'; if (s < 3600) return `in ${Math.round(s / 60)}m`; if (s < 86400) return `in ${Math.round(s / 3600)}h`;
	return new Date(ts).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
}
const dur = (s) => (s == null ? '' : s < 60 ? `${Math.round(s)}s` : s < 3600 ? `${Math.floor(s / 60)}m${String(Math.round(s % 60)).padStart(2, '0')}` : `${(s / 3600).toFixed(1)}h`);
const usd = (c) => (c == null ? '' : `$${c < 0.995 ? c.toFixed(2) : c.toFixed(c < 10 ? 2 : 0)}`);
const JB_WORD = { ok: 'ok', failed: 'failing', running: 'running', paused: 'paused', disabled: 'disabled', new: 'never run', unsynced: 'not synced', skipped: 'skipped', waiting: 'waiting' };
// a job that wakes an existing chat (cjob session = "<id>", 2026-12-01): its title, or the start of its id
const wakeName = (w) => w.title || `chat ${w.session.slice(0, 8)}`;
function jbTicks(j) {
	return h('div', { class: 'jb-ticks', 'aria-label': `last ${j.history.length} runs` }, j.history.map((r) => h('i', { class: r.skipped ? 'skip' : r.ok ? 'ok' : 'bad', title: `${new Date(r.at).toLocaleString()} · ${r.skipped ? 'skipped' : r.ok ? 'ok' : 'exit ' + r.rc} · ${dur(r.dur)}${r.cost ? ' · ' + usd(r.cost) : ''}` })));
}
// due while its machine was offline (lib/jobs-builtin.mjs hold): one start when it is back
const waitText = (j) => { const t = ago(j.waiting.since); return `starts when ${j.machine.name} is back · due ${/\d[mhd]$/.test(t) ? t + ' ago' : t}${j.waiting.missed > 1 ? `, missed ${j.waiting.missed} times: it runs once` : ''}`; };
function jbCard(j) {
	const el = h('div', { class: `jb-card s-${j.status}`, tabindex: 0, role: 'button' });
	const tags = [h('span', { class: 'bd-tag', title: j.wake ? `wakes the chat "${wakeName(j.wake)}" with its prompt` : null }, j.wake ? `wakes · ${trunc(wakeName(j.wake), 28)}` : j.type === 'claude' ? `claude · ${j.model}` : 'cmd')];
	if (j.account && j.account !== 'personal') tags.push(h('span', { class: 'bd-tag a-w' }, j.account));
	if (j.machine) tags.push(h('span', { class: 'bd-tag', title: 'the machine it runs on' }, j.machine.name));
	el.append(h('div', { class: 'jb-h' }, h('span', { class: `jb-dot ${j.status}` }), h('b', { class: 'jb-n' }, j.name), ...tags, h('span', { class: 'jb-st' }, jbWord(j.status), j.fails > 1 ? ` ×${j.fails}` : '')));
	if (j.description) el.append(h('div', { class: 'jb-d' }, j.description));
	const when = j.status === 'running' ? ['running ', j.current ? `for ${dur((Date.now() - j.current.start) / 1000)}` : ''] : j.paused ? ['paused'] : j.status === 'waiting' ? [waitText(j)] : j.manual ? ['manual only'] : j.next ? [`next ${soon(j.next)}`] : ['no next run'];
	el.append(h('div', { class: 'bd-m' }, j.status === 'running' ? h('span', { class: 'tspin' }) : null, h('span', null, ...when), j.schedule.length ? h('code', { class: 'jb-cal' }, j.schedule.join(' · ')) : null, j.history.length ? jbTicks(j) : null));
	if (j.last) el.append(h('div', { class: 'jb-last' + (j.last.ok ? '' : ' bad') }, h('span', { class: 'jb-r' }, `${j.last.skipped ? '↷' : j.last.ok ? '✓' : '✗ ' + j.last.rc} ${ago(j.last.start)}${j.last.duration != null ? ' · ' + dur(j.last.duration) : ''}${j.last.cost ? ' · ' + usd(j.last.cost) : ''}`), ' ', trunc(j.last.summary.split('\n')[0], 140)));
	const open = () => jobSheet(j.name);
	el.addEventListener('click', open); el.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target === el) open(); else cardKeys(e, el, '.jb-card'); });
	return el;
}
function paintJobs() {
	const D = JB.data;
	$('jb-cost').textContent = D.week?.cost ? `${usd(D.week.cost)} on Claude this week` : '';
	$('jb-filter').replaceChildren(...JB_FILTERS.map(([k, name]) => h('button', { type: 'button', class: k === JB.filter ? 'on' : '', role: 'radio', 'aria-checked': String(k === JB.filter), onclick: () => { JB.filter = k; lsSet('jobs-filter', k === 'all' ? '' : k); paintJobs(); } }, name)));
	const pick = { all: () => true, bad: (j) => j.status === 'failed' || j.status === 'unsynced', claude: (j) => j.type === 'claude', off: (j) => j.paused || !j.enabled }[JB.filter] || (() => true);
	const vis = D.jobs.filter(pick);
	const groups = [
		['Needs a look', vis.filter((j) => j.status === 'failed' || j.status === 'unsynced')],
		['Running', vis.filter((j) => j.status === 'running')],
		['Waiting for a machine', vis.filter((j) => j.status === 'waiting')],
		['Scheduled', vis.filter((j) => ['ok', 'new', 'skipped'].includes(j.status) && !j.manual).sort((a, b) => (a.next || 9e15) - (b.next || 9e15))],
		['Manual', vis.filter((j) => ['ok', 'new', 'skipped'].includes(j.status) && j.manual)],
		['Paused', vis.filter((j) => j.status === 'paused' || j.status === 'disabled')],
	].filter(([, l]) => l.length);
	$('jb-list').replaceChildren(...(groups.length ? groups.map(([name, l]) => h('div', { class: 'jb-group' }, h('div', { class: 'bd-sep' }, `${name} · ${l.length}`), h('div', { class: 'jb-grid' }, l.map(jbCard)))) : [D.jobs.length ? emptyState('Nothing found.', 'Try another filter.') : emptyState('No jobs yet.', 'Tap + New to schedule one.')]),
		D.dry ? h('div', { class: 'bd-empty' }, 'Test instance: actions are logged by the server, not run (JOBS_DRYRUN=1).') : '');
}
// a chat in the jobs folder with the request already in the message box (not sent: he reads it first)
async function jobChat(text, title) {
	const dir = JB.data.dir; if (!dir) return fail(new Error('jobs folder unknown'));
	try {
		const r = await api('POST', '/api/sessions', { cwd: dir, account: S.defaultAccount });
		if (title) api('PATCH', `/api/sessions/${r.id}`, { title }).catch(() => {});
		closeSheet(); await loadSessions(); go(`#/s/${r.id}`);
		setTimeout(() => { $input.value = text; $input.dispatchEvent(new Event('input')); saveDraft(); $input.focus(); }, 300);
	} catch (e) { fail(e); }
}
const CJOB_HELP = 'Jobs are run by build\'s scheduler: one folder per job under workspace/jobs with a job.toml; after editing a job.toml, sync it (`cjob sync`, see workspace/tools/cjob/README).';
// which runner the server uses (packaging, 2026-11-30): cjob (the maintainer's server) or build's own (lib/jobs-builtin.mjs, the packaged build)
const BUILTIN = () => JB.data.backend === 'builtin';
const jobHelp = () => JB.data.help || CJOB_HELP;
const jbWord = (st) => st === 'unsynced' && BUILTIN() ? 'has errors' : JB_WORD[st] || st;
async function jobSheet(name, { tab = 'runs', run = null } = {}) {
	let d; try { d = await api('GET', `/api/jobs/${name}`); } catch (e) { return fail(e); }
	const { machinePick, tomlMachine } = await jobsMachine().catch(() => ({ machinePick: () => null, tomlMachine: (t) => t }));
	const box = h('div', { class: 'jb-sheet' });
	const st = { tab, run };
	const act = (action, msg) => async () => { try { await jbAct(name, action); toast(msg); setTimeout(() => refresh(), 900); loadJobs(); } catch (e) { fail(e); } };
	const refresh = async () => { try { d = await api('GET', `/api/jobs/${name}`); paint(); } catch {} };
	JB.open = { name, sheet: box, refresh, get tab() { return st.tab; } };
	const facts = () => {
		const rows = [];
		const row = (k, ...v) => rows.push(h('div', { class: 'jb-fact' }, h('span', null, k), h('div', null, ...v)));
		if (d.schedule.length) row('Schedule', ...d.upcoming.map((u) => h('div', null, h('code', null, u.expr), u.ok ? h('span', { class: 'dim' }, ' → ', u.at.map((t) => new Date(t).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })).join(', ')) : h('span', { class: 'bad' }, ' ', u.error))));
		else row('Schedule', 'manual only (no schedule)');
		if (d.wake) row('Wakes', h('a', { href: `#/s/${d.wake.session}`, onclick: (e) => { e.preventDefault(); closeSheet(); go(`#/s/${d.wake.session}`); } }, wakeName(d.wake)),
			h('div', { class: 'dim' }, `an existing chat, sent the prompt through build · busy: ${d.wake.ifBusy} · asking you: ${d.wake.ifAsking} · gone: ${d.wake.ifGone}`));
		else row('Type', d.type === 'claude' ? `Claude, ${d.model}${d.account && d.account !== 'personal' ? ` on the ${d.account} account` : ''}` : 'command');
		if (d.guard) row('Guard', [d.guard.untrusted ? `untrusted input${d.guard.twoPass ? ', two passes' : ''}` : 'trusted input', d.guard.maxTurns ? `max ${d.guard.maxTurns} turns` : '', d.guard.maxCost != null ? `max $${d.guard.maxCost} a run` : ''].filter(Boolean).join(' · '));
		for (const w of d.warnings || []) row('Warning', h('span', { class: 'bad' }, w));
		if (BUILTIN() && d.type === 'claude' && (JB.data.machines || d.machine)) {
			row('Runs on', machinePick(JB.data.machines || [], d.machine || null, async (to) => {
				try { await jbAct(name, 'save', { toml: tomlMachine(d.toml, to) }); toast(to ? 'Saved. The folder must exist on that machine.' : 'Saved'); } catch (e) { fail(e); }
				refresh(); loadJobs();
			}), d.machine?.missing ? h('div', { class: 'bad' }, 'No paired machine has this name.') : d.status === 'waiting' ? h('div', { class: 'dim' }, `Waiting: ${waitText(d)}.`) : null);
		}
		row('Folder', h('code', null, d.cwd || '~'));
		row('Notify', `${d.notify} · timeout ${d.timeout}`);
		row('File', h('a', { href: '#', onclick: (e) => { e.preventDefault(); closeSheet(); openViewer(d.tomlPath); } }, d.tomlPath));
		return h('div', { class: 'jb-facts' }, rows);
	};
	const runsPane = () => {
		if (!d.runs.length && !d.current) return h('div', { class: 'bd-empty' }, 'No runs yet.');
		const list = h('div', { class: 'jb-runs' });
		if (d.current) list.append(h('button', { type: 'button', class: 'jb-run cur', onclick: () => { st.tab = 'log'; st.run = null; paint(); } }, h('span', { class: 'tspin' }), h('span', { class: 'jb-when' }, 'now'), h('span', { class: 'jb-sum' }, `running for ${dur((Date.now() - d.current.start) / 1000)} · tap to follow the log`)));
		for (const r of d.runs) list.append(h('button', { type: 'button', class: 'jb-run' + (r.ok ? '' : ' bad'), onclick: () => { st.tab = 'log'; st.run = r; paint(); } },
			h('span', { class: 'jb-ok' }, r.skipped ? '↷' : r.ok ? '✓' : `✗${r.rc}`), h('span', { class: 'jb-when' }, new Date(r.start).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })),
			h('span', { class: 'jb-meta' }, [dur(r.duration), usd(r.cost), r.limit ? (r.limit === 'max_turns' ? 'turn limit' : 'spend cap') : '', r.trigger !== 'timer' ? r.trigger : ''].filter(Boolean).join(' · ')), h('span', { class: 'jb-sum' }, trunc(r.summary.split('\n')[0], 120))));
		return list;
	};
	const logPane = () => {
		const r = st.run, pre = h('pre', { class: 'jb-log' }, 'Loading…');
		const head = h('div', { class: 'jb-loghead' }, h('button', { class: 'bd-btn', type: 'button', onclick: () => { st.tab = 'runs'; paint(); } }, '‹ Runs'),
			h('b', null, r ? new Date(r.start).toLocaleString() : 'Current run'), r ? h('span', { class: r.ok ? 'dim' : 'bad' }, r.ok ? ` ✓ ${dur(r.duration)}` : ` ✗ exit ${r.rc} after ${dur(r.duration)}`) : null);
		const tools = h('div', { class: 'bd-opts' });
		if (r?.session) tools.append(h('button', { class: 'bd-btn pri', type: 'button', onclick: () => { closeSheet(); go(`#/s/${r.session}`); } }, r.wake ? 'Open the chat' : 'Open the Claude transcript'));
		const out = h('div', null, head, r?.summary && d.type === 'claude' ? h('div', { class: 'jb-result prose' }, md(r.summary)) : null, tools, pre);
		let size = 0, path = null;
		const pull = async (first) => {
			if (!box.isConnected || st.tab !== 'log' || $('sheet').hidden) return clearInterval(JB.follow); // also when the sheet is closed (architecture review, 2026-11-25)
			try {
				const q = new URLSearchParams(r ? { run: r.id } : {}); if (!first) q.set('from', size);
				const L = await api('GET', `/api/jobs/${name}/log?${q}`);
				const near = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 40;
				if (first) { pre.textContent = (L.cut ? '… (only the last 96 KB)\n' : '') + L.text; path = L.path; if (!tools.querySelector('.vw')) tools.append(h('button', { class: 'bd-btn vw', type: 'button', onclick: () => { closeSheet(); openViewer(path); } }, 'Open in the file viewer')); }
				else if (L.text) pre.textContent += L.text;
				size = L.size; if (first || near) pre.scrollTop = pre.scrollHeight;
				if (L.done) {
					clearInterval(JB.follow);
					if (!r) { // the run ended: show it as a finished run, once (refresh() would rebuild this pane and pull again, forever)
						d = await api('GET', `/api/jobs/${name}`);
						st.run = d.runs.find((x) => x.id === L.id) || { id: L.id, start: Date.now(), ok: true, rc: 0, duration: 0, summary: '' };
						if (box.isConnected && st.tab === 'log') paint();
					}
				}
			} catch (e) { pre.textContent = e.message; clearInterval(JB.follow); }
		};
		clearInterval(JB.follow); pull(true); if (!r) JB.follow = setInterval(() => pull(false), 2000);
		return out;
	};
	const editPane = () => {
		const ta = h('textarea', { class: 'jb-toml', spellcheck: 'false', rows: 18 }); ta.value = d.toml || '';
		const msg = h('div', { class: 'sub jb-msg' }, BUILTIN() ? 'Checked before it is written; the new schedule is live as soon as it is saved. The previous file is kept as .job.toml.prev.' : 'Checked with the scheduler\'s own rules before it is written; saving syncs it. The previous file is kept as .job.toml.prev.');
		const check = async () => { const v = await api('POST', '/api/jobs/check', { name, toml: ta.value }); msg.className = 'sub jb-msg ' + (v.ok ? 'good' : 'bad'); msg.textContent = v.ok ? `Valid. ${v.job.schedule ? 'Schedule: ' + [].concat(v.job.schedule).join(', ') : 'No schedule: manual only.'}` : v.error; return v.ok; };
		const save = async () => { try { if (!(await check())) return; const r = await jbAct(name, 'save', { toml: ta.value }); toast(r.dry ? 'Checked (test instance: not written)' : BUILTIN() ? 'Saved' : r.ok ? 'Saved and synced' : 'Saved, but the sync reported: ' + r.sync); st.tab = 'runs'; refresh(); loadJobs(); } catch (e) { msg.className = 'sub jb-msg bad'; msg.textContent = e.message; } };
		ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); save(); } if (e.key === 'Tab') { e.preventDefault(); ta.setRangeText('\t', ta.selectionStart, ta.selectionEnd, 'end'); } });
		return h('div', null, ta, msg, h('div', { class: 'bd-opts' }, h('button', { class: 'bd-btn pri', type: 'button', onclick: save }, 'Save'), h('button', { class: 'bd-btn', type: 'button', onclick: () => check().catch(fail) }, 'Check'), h('button', { class: 'bd-btn', type: 'button', onclick: () => { st.tab = 'runs'; paint(); } }, 'Cancel')));
	};
	const askBox = () => {
		const ta = h('textarea', { class: 'field jb-ask', rows: 3, placeholder: `e.g. "run it at 7 instead", "why did the last run fail?", "only notify on failure"` });
		const go2 = () => jobChat(`About the job "${name}" (${d.tomlPath}): ${ta.value.trim() || '…'}\n\n(${jobHelp()} Its runs and logs are in ${d.runsDir || `~/.local/state/cjob/${name}/runs/`}.)`, `Job: ${name}`);
		ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); go2(); } });
		return h('div', null, h('p', { class: 'sub' }, 'Opens a new chat in the jobs folder with this in its message box, for you to send.'), ta, h('div', { class: 'bd-opts' }, h('button', { class: 'bd-btn pri', type: 'button', onclick: go2 }, 'Open the chat'), h('button', { class: 'bd-btn', type: 'button', onclick: () => { st.tab = 'runs'; paint(); } }, 'Cancel')));
	};
	const what = () => (d.prompt || d.command) ? h('details', { class: 'jb-what' }, h('summary', null, d.type === 'claude' ? 'Prompt' : 'Command'), d.prompt ? h('div', { class: 'prose' }, md(d.prompt)) : h('pre', null, d.command)) : null;
	function paint() {
		const running = d.status === 'running';
		const btns = h('div', { class: 'bd-opts jb-acts' },
			running ? h('button', { class: 'bd-btn', type: 'button', onclick: act('stop', 'Stopping') }, 'Stop') : h('button', { class: 'bd-btn pri', type: 'button', disabled: !d.synced, onclick: act('run', 'Started') }, 'Run now'),
			d.schedule.length ? (d.paused ? h('button', { class: 'bd-btn', type: 'button', onclick: act('resume', 'Resumed: the timer is on again') }, 'Resume') : h('button', { class: 'bd-btn', type: 'button', onclick: act('pause', 'Paused: no timed runs until you resume') }, 'Pause')) : null,
			h('button', { class: 'bd-btn' + (st.tab === 'edit' ? ' on' : ''), type: 'button', onclick: () => { st.tab = 'edit'; paint(); } }, 'Edit'),
			h('button', { class: 'bd-btn' + (st.tab === 'ask' ? ' on' : ''), type: 'button', onclick: () => { st.tab = 'ask'; paint(); } }, 'Ask Claude'));
		const pane = st.tab === 'log' ? logPane() : st.tab === 'edit' ? editPane() : st.tab === 'ask' ? askBox() : h('div', null, facts(), what(), h('div', { class: 'bd-sep' }, `Runs · ${d.runs.length}${d.runs.length >= 50 ? '+' : ''}`, d.history.length ? jbTicks(d) : ''), runsPane());
		box.replaceChildren(h('h2', null, h('span', { class: `jb-dot ${d.status}` }), ' ', name, h('span', { class: 'jb-st' }, ' ', jbWord(d.status))), d.description ? h('p', { class: 'sub' }, d.description) : '', btns, pane); // '' not null: replaceChildren prints null as text
	}
	paint();
	openSheet(box);
	if (st.tab === 'edit') setTimeout(() => box.querySelector('textarea')?.focus(), 50);
}
function newJobSheet() {
	const name = h('input', { class: 'field', type: 'text', placeholder: 'name, e.g. backup-photos', 'aria-label': 'Job name', autocapitalize: 'off', spellcheck: 'false' });
	const kind = { v: 'cmd' };
	const tpl = () => BUILTIN() ? (kind.v === 'claude'
		? `description = ""\ntype = "claude"\nschedule = "Mon..Fri 08:00"   # calendar (daily, *:0/15, Sat 10:00 Europe/London) or cron; a list is allowed; delete = manual only\nprompt = """\nWhat Claude should do each run.\n"""\nmodel = "sonnet"\nmax_turns = 30\nmax_cost_usd = 2.0             # spend cap per run, in dollars\nuntrusted_input = true        # only the tools below, turn limit; false only for a job that never reads mail, texts or web pages\nallowed_tools = ["Read"]      # e.g. "Edit(//path/**)", "Bash(python3 -I /path/script.py:*)", "mcp__server__tool"\ncwd = "~"\ntimeout = "30min"\nnotify = "failure"            # failure | always | never\nenabled = true\npersistent = true             # run once after build was down at the scheduled time\n`
		: `description = ""\ntype = "cmd"\nschedule = "daily"             # calendar (hourly, *:0/15, Mon..Fri 08:00) or cron (0 8 * * 1-5); delete = manual only\ncommand = "echo hello"\ncwd = "~"\ntimeout = "15min"\nnotify = "failure"            # failure | always | never\nenabled = true\n`)
		: kind.v === 'claude'
		? `description = ""\ntype = "claude"\nschedule = "Mon..Fri 08:00"   # systemd OnCalendar; a list is allowed; delete = manual only\nprompt = """\nWhat Claude should do each run.\n"""\nmodel = "sonnet"\nmax_turns = 30\ncwd = "~"\ntimeout = "15min"\nnotify = "failure"            # failure | always | never\nenabled = true\nneeds_nas = true\n`
		: `description = ""\ntype = "cmd"\nschedule = "daily"             # systemd OnCalendar: hourly, *:0/15, Mon..Fri 08:00 …; delete = manual only\ncommand = "echo hello"\ncwd = "~"\ntimeout = "15min"\nnotify = "failure"            # failure | always | never\nenabled = true\nneeds_nas = true\n`;
	const ta = h('textarea', { class: 'jb-toml', spellcheck: 'false', rows: 14 }); ta.value = tpl();
	const where = h('div', { class: 'bd-opts' }), paintWhere = () => { where.replaceChildren(...(BUILTIN() && kind.v === 'claude' && JB.data.machines && JM ? ['Runs on', JM.machinePick(JB.data.machines, null, (to) => { ta.value = JM.tomlMachine(ta.value, to); })] : [])); };
	if (!JM) jobsMachine().then(paintWhere, () => {});
	const seg = h('div', { class: 'bd-seg' }, ['cmd', 'claude'].map((k) => h('button', { type: 'button', class: k === kind.v ? 'on' : '', onclick: (e) => { kind.v = k; for (const b of seg.children) b.classList.toggle('on', b === e.currentTarget); ta.value = tpl(); paintWhere(); } }, k === 'cmd' ? 'Command' : 'Claude prompt')));
	const msg = h('div', { class: 'sub jb-msg' }, '');
	const create = async () => {
		const n = name.value.trim();
		if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(n)) { msg.className = 'sub jb-msg bad'; msg.textContent = 'Name: lowercase letters, digits and dashes.'; return; }
		if (JB.data.jobs.some((j) => j.name === n)) { msg.className = 'sub jb-msg bad'; msg.textContent = 'There is already a job with that name.'; return; }
		try { const r = await jbAct(n, 'save', { toml: ta.value }); toast(r.dry ? 'Checked (test instance: not written)' : `Created ${n}`); closeSheet(); await loadJobs(); if (!r.dry) jobSheet(n); } catch (e) { msg.className = 'sub jb-msg bad'; msg.textContent = e.message; }
	};
	const desc = h('textarea', { class: 'field jb-ask', rows: 3, placeholder: 'e.g. "every weekday at 7, check the NAS free space and push me if it is under 10%"' });
	openSheet(h('div', { class: 'jb-sheet' }, h('h2', null, 'New job'),
		h('div', { class: 'bd-sep' }, 'Describe it to Claude'), desc,
		h('div', { class: 'bd-opts' }, h('button', { class: 'bd-btn pri', type: 'button', onclick: () => jobChat(`Make a new job: ${desc.value.trim() || '…'}\n\n(${jobHelp()} Look at a few existing jobs first and follow their style. Test the command once by hand before scheduling it, then show me the job.toml.)`, 'New job') }, 'Open a chat with this')),
		h('div', { class: 'bd-sep' }, 'Or write the job.toml'), name, seg, where, ta, msg,
		h('div', { class: 'bd-opts' }, h('button', { class: 'bd-btn pri', type: 'button', onclick: create }, 'Create'), h('button', { class: 'bd-btn', type: 'button', onclick: async () => { const v = await api('POST', '/api/jobs/check', { name: name.value.trim() || 'new-job', toml: ta.value }).catch((e) => ({ ok: false, error: e.message })); msg.className = 'sub jb-msg ' + (v.ok ? 'good' : 'bad'); msg.textContent = v.ok ? 'Valid.' : v.error; } }, 'Check'))));
	setTimeout(() => desc.focus(), 50);
}
$('open-jobs').addEventListener('click', () => (JB.on ? jobsBack() : go('#/jobs')));
$('jb-close').addEventListener('click', jobsBack);
$('jb-menu').addEventListener('click', () => { $app.classList.add('drawer-open'); loadSessions(); });
$('jb-new').addEventListener('click', newJobSheet);
return { showJobs, jobsBack, loadJobs, jbSoon, newJobSheet, jobsOn: () => JB.on };
}
