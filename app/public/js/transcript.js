// The transcript renderer: everything that draws the open chat from the event stream (render, renderEv), the tool steps and their groups,
// thinking, streamed and final text, the message times, the glide and the end-following scroll, the peer / build / wake notes and Follow
// pills, read aloud and the working line. Moved verbatim out of app.js (the app.js split, wave 2, 2026-11-27) like activity.js and
// composer.js: pure helpers come from core.js, the app-level pieces it needs are handed in by app.js (ctx), and initTranscript() hands back
// what app.js and the other modules call. Its top level only declares and imports; the timers and listeners are set up when app.js
// calls initTranscript. R (the open chat's render state) and stuck (the reader follows the end) are `let`s that app.js reassigns, so they
// are read and written through `app` (accessors defined in app.js), never copied. The cards, the sign-in card, the message sheet and the
// composer's file tag come from inits that run later, so they arrive as wrappers.
import { iconSvg } from '/js/icons.js'; import { chatNames } from '/js/marks.js'; import { initTurnCards, TURN_CARD_TOOLS } from '/js/turn-cards.js'; import { clampAttrs } from '/js/tabkeys.js'; import { injected, stateOf, NOT_FROM, quickThought } from '/js/injected.js'; import { sysRowEl, longPressMenu, echoInj, echoRow, compactRow, qtLine } from '/js/sysmsg.js'; import { h, $, api, base, trunc, toast, fail, SITE, tileSrc, hooks, goHash, localTimes, announce } from '/js/core.js'; import { armTables } from '/js/md-tables.js'; import { deskStep, deskLinks, deskShot, shotLink, DESK_TOOL } from '/js/desk-host.js';
export function initTranscript(ctx) {
const { app, S, $log, md, escHtml, fileUrl, inlObserver, inlineFiles, replyPin, filesShown, filesSoon, noteToolFile, mediaKind, isPinned, identColor, identicon, fileTag, loginCard, messageSheet, seen, stop, paintSuggests, carrySoon, permAnalysis, permissionCard, planCard, qResolved, questionCard, secretCard } = ctx; const TC = initTurnCards({ append: (n) => append(n), S, live: () => !app.R.catching }); // the checklist (TodoWrite / task tools) and wrap_up cards
/* ---------- tool descriptions ---------- */
const fmtDur = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); if (s < 60) return `${s}s`; const m = Math.floor(s / 60); if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`; return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`; };
const fmtTokens = (n) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n));
// Claude Code's memory lives in ~/.claude/projects/<project>/memory/: a write there is a memory, not a file (Sean, 2026-10-22)
const MEMORY_PATH = /\/\.claude\/projects\/[^/]+\/memory\/([^/]+)$/;
const memorySlug = (p) => { const m = MEMORY_PATH.exec(p || ''); return m ? m[1].replace(/\.md$/, '') : null; };
// a chat named in a buildctl call: its title when the page knows it, "this chat" when left out, else "chat 1a2b3c4d"
const chatOf = (id) => (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id || '') && id !== S.current ? id : null); // the chat's mark goes before its name
const chatName = (id) => (!id || id === 'this' || id === S.current ? 'this chat' : trunc(S.sessions.find((x) => x.id === id)?.title || `chat ${String(id).slice(0, 8)}`, 50)); const DELIVERY = { waiting: 'queued, waiting for next step', seen: 'seen by Claude', next: 'sent after this reply', dropped: 'not read: dropped when the turn stopped', lost: 'not read: the chat stopped first' }; const deliveryFlag = (st) => h('div', { class: 'flag' + (DELIVERY[st] ? ` dl dl-${st}` : '') }, DELIVERY[st] || 'sent while Claude was working'); // a message sent into a running turn: where it is (lib/msg-delivery.mjs; 'delivery' events update it live)
function describe(name, input = {}) {
	const i = input || {};
	const code = (s, n = 64) => ({ code: trunc(s, n) });
	const mem = memorySlug(i.file_path);
	if (mem && (name === 'Read' || name === 'Edit' || name === 'Write' || name === 'MultiEdit')) {
		const index = mem === 'MEMORY';
		if (name === 'Read') return { cat: 'memory', done: index ? 'Read the memory index' : 'Read a memory:', run: index ? 'Reading the memory index' : 'Reading a memory:', obj: index ? '' : mem };
		if (name === 'Write') return { cat: 'memory', saved: true, done: index ? 'Rewrote the memory index' : 'Saved a memory:', run: index ? 'Rewriting the memory index' : 'Saving a memory:', obj: index ? '' : mem, file: i.file_path };
		return { cat: 'memory', saved: true, done: index ? 'Updated the memory index' : 'Updated a memory:', run: index ? 'Updating the memory index' : 'Updating a memory:', obj: index ? '' : mem, file: i.file_path };
	}
	if (name.startsWith('mcp__build__desktop_')) { const dk = deskStep(name, i); if (dk) return dk; } // the desktop's name opens it docked (js/desk-host.js)
	switch (name) {
		case 'Bash': return { cat: 'cmd', done: 'Ran', run: 'Running', obj: code(i.command) };
		case 'Read': return { cat: 'read', done: 'Read', run: 'Reading', obj: base(i.file_path), fp: i.file_path };
		case 'Edit': case 'MultiEdit': case 'NotebookEdit': return { cat: 'edit', done: 'Edited', run: 'Editing', obj: base(i.file_path || i.notebook_path), file: i.file_path, fp: i.file_path || i.notebook_path };
		case 'Write': return { cat: 'edit', done: 'Wrote', run: 'Writing', obj: base(i.file_path), file: i.file_path, fp: i.file_path };
		case 'Glob': return { cat: 'search', done: 'Looked for', run: 'Looking for', obj: code(i.pattern, 40) };
		case 'Grep': return { cat: 'search', done: 'Searched for', run: 'Searching for', obj: code(i.pattern, 40) };
		case 'WebSearch': return { cat: 'web', done: 'Searched the web for', run: 'Searching the web for', obj: trunc(i.query, 50) };
		case 'WebFetch': { let host = i.url; try { host = new URL(i.url).hostname; } catch {} return { cat: 'web', done: 'Fetched', run: 'Fetching', obj: host }; }
		case 'TodoWrite': return { cat: 'plan', done: 'Updated the plan', run: 'Updating the plan', obj: '' };
		case 'TaskCreate': return { cat: 'plan', done: 'Added to the plan:', run: 'Adding to the plan:', obj: trunc(i.subject || i.description, 60) };
		case 'TaskUpdate': return { cat: 'plan', done: i.status === 'completed' ? 'Ticked off a plan item' : i.status === 'in_progress' ? 'Started a plan item' : 'Updated the plan', run: 'Updating the plan', obj: '' };
		case 'TaskList': case 'TaskGet': return { cat: 'plan', done: 'Checked the plan', run: 'Checking the plan', obj: '' };
		case 'TaskOutput': case 'BashOutput': return { cat: 'bg', done: 'Checked on background work', run: 'Checking on background work', obj: '' };
		case 'TaskStop': case 'KillShell': return { cat: 'bg', done: 'Stopped background work', run: 'Stopping background work', obj: '' };
		case 'ExitPlanMode': return { cat: 'ask', done: 'Presented a plan', run: 'Presenting a plan', obj: '' };
		case 'Task': case 'Agent': return { cat: 'agent', done: 'Subagent finished:', run: 'Subagent working:', obj: trunc(i.description || i.prompt, 60) };
		case 'AskUserQuestion': return { cat: 'ask', done: 'Asked you a question', run: 'Asking you a question', obj: '' };
		case 'Skill': return { cat: 'other', done: 'Used skill', run: 'Using skill', obj: i.skill || i.command || '' };
		case 'Monitor': return { cat: 'bg', done: 'Started a monitor:', run: 'Starting a monitor:', obj: trunc(i.description || i.command, 60) };
		// build's own run_script (lib/script.mjs): one step, its tool calls nested under it like a subagent's
		case 'mcp__build__run_script': return { cat: 'cmd', done: 'Ran a script:', run: 'Running a script:', obj: trunc(i.description || String(i.code || '').trim().split('\n')[0], 60) };
		case 'mcp__build__request_secret': return { cat: 'ask', done: 'Asked you for a secret:', run: 'Asking you for a secret:', obj: trunc(i.label || '', 60) };
		// build's own chat tools (Ben, 2026-11-30: links "nice and pretty"): plain words and the chat's title, never a bare session id
		// send (2026-12-11), and the four tools it replaced in older transcripts: worded by where it went (to: auto / new / a chat)
		case 'mcp__buildctl__send': case 'mcp__buildctl__dispatch': case 'mcp__buildctl__new_chat': case 'mcp__buildctl__send_message': case 'mcp__buildctl__send_message_with_reply': { const n = name.slice(15), to = n === 'send' ? i.to : n === 'dispatch' ? 'auto' : n === 'new_chat' ? 'new' : i.chat, ask = n === 'send' ? i.reply : n === 'send_message_with_reply';
			return to === 'auto' ? { cat: 'chats', done: 'Dispatched:', run: 'Dispatching:', obj: trunc(i.text || '', 60) } : to === 'new' ? { cat: 'chats', done: 'Started a chat in', run: 'Starting a chat in', obj: trunc(i.project || '', 40) } : { cat: 'chats', done: ask ? 'Asked' : 'Sent a message to', run: ask ? 'Asking' : 'Sending a message to', chat: chatOf(to), obj: chatName(to) }; }
		case 'mcp__buildctl__get_reply': return { cat: 'chats', done: 'Read the reply from', run: 'Waiting for the reply from', chat: chatOf(i.chat), obj: chatName(i.chat) };
		case 'mcp__buildctl__chat_status': return i.chat ? { cat: 'chats', done: 'Checked on', run: 'Checking on', chat: chatOf(i.chat), obj: chatName(i.chat) } : { cat: 'chats', done: 'Checked on build\'s chats', run: 'Checking on build\'s chats', chat: chatOf(i.chat), obj: '' };
		case 'mcp__buildctl__get_chat_summary': return { cat: 'chats', done: 'Summarized', run: 'Summarizing', chat: chatOf(i.chat), obj: chatName(i.chat) };
		case 'mcp__buildctl__follow_chat': return { cat: 'chats', done: i.stop ? 'Stopped following' : 'Followed', run: i.stop ? 'Stopping following' : 'Following', chat: chatOf(i.chat), obj: chatName(i.chat) };
		case 'mcp__buildctl__list_chats': return { cat: 'chats', done: 'Looked through the chats', run: 'Looking through the chats', obj: i.q ? `"${trunc(i.q, 40)}"` : '' };
		case 'mcp__buildctl__recent_updates': return { cat: 'chats', done: 'Checked for updates', run: 'Checking for updates', obj: '' };
		case 'mcp__buildctl__rename_chat': return { cat: 'chats', done: 'Renamed', run: 'Renaming', chat: chatOf(i.chat), obj: `${chatName(i.chat)} → ${trunc(i.title || '', 40)}` };
		case 'mcp__buildctl__set_model': return { cat: 'chats', done: 'Set the model of', run: 'Setting the model of', chat: chatOf(i.chat), obj: `${chatName(i.chat)}: ${i.model || ''}` };
		case 'mcp__buildctl__set_effort': return { cat: 'chats', done: 'Set the effort of', run: 'Setting the effort of', chat: chatOf(i.chat), obj: `${chatName(i.chat)}: ${i.effort || ''}` };
		case 'mcp__buildctl__pin_chat': return { cat: 'chats', done: i.pinned === false ? 'Unpinned' : 'Pinned', run: i.pinned === false ? 'Unpinning' : 'Pinning', chat: chatOf(i.chat), obj: chatName(i.chat) };
		case 'mcp__buildctl__move_chat': return { cat: 'chats', done: i.cancel ? 'Kept in place' : 'Moved', run: i.cancel ? 'Keeping in place' : 'Moving', chat: chatOf(i.chat), obj: `${chatName(i.chat)}${i.project ? ` → ${i.project}` : ''}${i.account ? ` (${i.account})` : ''}` };
		default: {
			const m = /^mcp__(.+?)__(.+)$/.exec(name);
			const first = Object.values(i).find((v) => typeof v === 'string');
			return { cat: 'other', done: m ? `${m[1]}: ${m[2]}` : name, run: m ? `${m[1]}: ${m[2]}` : name, obj: first ? trunc(first, 50) : '' };
		}
	}
}
function labelNodes(step, running, link = false) {
	const d = step.d;
	if (step.thinking) {
		// most thinking is redacted by the API: then the token estimate and the clock are all there is to show
		const tok = step.tokens ? ` · ~${fmtTokens(step.tokens)} tokens` : '';
		if (step.live) return [`Thinking${tok}${step.since ? ' · ' + fmtDur(Date.now() - step.since) : ''}`];
		return [step.took == null ? 'Thought it through' : step.took < 1500 ? `Thought briefly${tok}` : `Thought for ${fmtDur(step.took)}${tok}`];
	}
	const out = [step.blocked ? 'Blocked:' : step.launched ? 'Subagent started in the background:' : running ? d.run : d.done];
	// a file (or a desktop) a tool step touched opens in the viewer (the dock); only on the step's own row and in step lists: a one-step turn's chip folds open
	if (d.chat) out.push(' ', identicon(d.chat));
	if (d.obj) out.push(' ', d.obj.code ? h('code', null, d.obj.code) : link && typeof d.desk === 'string' ? h('span', { class: 'sfp sdesk', 'data-desk': d.desk, title: 'Open it beside the chat' }, d.obj) : link && typeof d.fp === 'string' && d.fp ? h('span', { class: 'sfp', 'data-fp': d.fp, 'data-tool': '', title: d.fp + ' (open in the file viewer)' }, d.obj) : d.obj);
	out.push(...shotLink(step, link)); // a desktop screenshot's file (js/desk-host.js)
	if (step.bg) out.push(' (in the background)');
	if (step.sub) out.push(` · ${step.sub} step${step.sub === 1 ? '' : 's'}`);
	// a running subagent: its latest action, so the label moves as it works (the summary is in the detail)
	const lastSub = running && step.subSteps?.length ? step.subSteps[step.subSteps.length - 1] : null;
	if (lastSub?.d) out.push(' · ', ...labelNodes(lastSub, false).map((n) => (typeof n === 'string' ? n.toLowerCase() : n)));
	else if (step.progressNote && running) out.push(` · ${trunc(step.progressNote, 60)}`);
	return out;
}
function summarize(steps) {
	const real = steps.filter((s) => !s.thinking);
	if (!real.length) {
		if (!steps.some((s) => s.took != null)) return ['Thought it through'];
		const took = steps.reduce((a, s) => a + (s.took || 0), 0), tokens = steps.reduce((a, s) => a + (s.tokens || 0), 0);
		return [`${took < 1500 ? 'Thought briefly' : `Thought for ${fmtDur(took)}`}${tokens ? ` · ~${fmtTokens(tokens)} tokens` : ''}`];
	}
	if (real.length === 1) return labelNodes(real[0], false, real[0].d.cat === 'desk'); // a desktop's name stays a link on the chip (it opens the dock, not the fold)
	const files = new Set(real.filter((s) => s.d.cat === 'edit').map((s) => s.d.file || s.d.obj));
	const n = (cat) => real.filter((s) => s.d.cat === cat).length;
	const saved = real.filter((s) => s.d.cat === 'memory' && s.d.saved).length;
	const parts = [];
	if (files.size) parts.push(`edited ${files.size} file${files.size === 1 ? '' : 's'}`);
	if (n('cmd')) parts.push(`ran ${n('cmd')} command${n('cmd') === 1 ? '' : 's'}`);
	if (n('read')) parts.push(`read ${n('read')} file${n('read') === 1 ? '' : 's'}`);
	if (n('search')) parts.push(`${n('search')} search${n('search') === 1 ? '' : 'es'}`);
	if (n('web')) parts.push(`${n('web')} web lookup${n('web') === 1 ? '' : 's'}`);
	if (n('agent')) parts.push(`${n('agent')} subagent${n('agent') === 1 ? '' : 's'}`);
	if (n('chats')) parts.push(`${n('chats')} step${n('chats') === 1 ? '' : 's'} with other chats`); if (n('desk')) parts.push(`${n('desk')} desktop step${n('desk') === 1 ? '' : 's'}`);
	if (saved) parts.push(`saved ${saved} memor${saved === 1 ? 'y' : 'ies'}`);
	if (n('memory') > saved) parts.push('recalled memories');
	if (n('plan')) parts.push('updated the plan');
	if (n('bg')) parts.push('background work');
	const other = real.length - n('cmd') - n('read') - n('search') - n('web') - n('agent') - n('chats') - n('desk') - n('memory') - n('plan') - n('bg') - real.filter((s) => s.d.cat === 'edit').length;
	if (other > 0) parts.push(`${other} other step${other === 1 ? '' : 's'}`);
	const text = parts.join(', ');
	return [`${real.length} steps · ` + text.charAt(0).toUpperCase() + text.slice(1), ...deskLinks(real)];
}
/* ---------- syntax colours on tool steps (Ben, 2026-11-17: "syntax highlighting on relevant tool call") ----------
   A Bash command as shell, Edit/MultiEdit/Write diffs and Read output in the file's language (from its extension), a
   run_script script as JavaScript, any other tool input as JSON. hlLines() colours the whole text in one pass (so a string
   or comment spanning lines stays right) and cuts the HTML into lines, closing the open spans at each line end and
   reopening them on the next, so a diff or a numbered Read can put each line in its own row. Over HL_MAX characters, or a
   language highlight.js does not know, the text stays plain. */
const HL_MAX = 200_000;
const HL_EXT = { js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript', mts: 'typescript', py: 'python', pyi: 'python', sh: 'bash', bash: 'bash', zsh: 'bash', fish: 'bash', yml: 'yaml', yaml: 'yaml', json: 'json', jsonl: 'json', jsonc: 'json', webmanifest: 'json', html: 'xml', htm: 'xml', xml: 'xml', svg: 'xml', plist: 'xml', css: 'css', scss: 'scss', less: 'less', rs: 'rust', go: 'go', rb: 'ruby', sql: 'sql', toml: 'ini', ini: 'ini', conf: 'ini', cfg: 'ini', service: 'ini', timer: 'ini', mount: 'ini', md: 'markdown', markdown: 'markdown', c: 'c', h: 'c', cc: 'cpp', cpp: 'cpp', hpp: 'cpp', java: 'java', kt: 'kotlin', swift: 'swift', php: 'php', lua: 'lua', pl: 'perl', r: 'r', cs: 'csharp', diff: 'diff', patch: 'diff', mk: 'makefile' };
function hlLangOf(p) {
	const name = String(p || '').split(/[/\\]/).pop().toLowerCase();
	if (/^(makefile|gnumakefile)$/.test(name)) return 'makefile';
	if (/^dockerfile/.test(name)) return 'dockerfile';
	if (/^\.(bash|zsh)rc$|^\.(bash_)?profile$|^\.zshenv$/.test(name)) return 'bash';
	const ext = name.includes('.') ? name.split('.').pop() : '';
	const lang = HL_EXT[ext] || '';
	return lang && window.hljs?.getLanguage(lang) ? lang : '';
}
function hlLines(text, lang) {
	text = String(text ?? '');
	if (!lang || !window.hljs || text.length > HL_MAX || !hljs.getLanguage(lang)) return null;
	let html; try { html = hljs.highlight(text, { language: lang, ignoreIllegals: true }).value; } catch { return null; }
	const out = [], open = []; let cur = '';
	for (const t of html.split(/(<span[^>]*>|<\/span>|\n)/)) {
		if (!t) continue;
		if (t === '\n') { out.push(cur + '</span>'.repeat(open.length)); cur = open.join(''); }
		else if (t.startsWith('<span')) { open.push(t); cur += t; }
		else if (t === '</span>') { open.pop(); cur += t; }
		else cur += t;
	}
	out.push(cur + '</span>'.repeat(open.length));
	return out;
}
// a <pre> of text coloured as lang (plain when it cannot be)
function hlPre(text, lang, attrs) {
	const pre = h('pre', attrs, text);
	const lines = hlLines(text, lang);
	if (lines) { pre.innerHTML = lines.join('\n'); pre.classList.add('hl'); }
	return pre;
}
// Read's output is "N<tab>line" per line (older versions "N→line"): colour the lines as the file, keep the numbers as a dim gutter
const READ_LINE = /^( *\d+)(\t|→)(.*)$/;
function readOut(result, path) {
	const lang = hlLangOf(path), rows = String(result || '').split('\n');
	const m = rows.map((l) => READ_LINE.exec(l));
	const n = m.filter(Boolean).length;
	if (!lang || n < Math.max(1, rows.length * 0.6)) return hlPre(result || '(no output)', '', null);
	const code = hlLines(m.filter(Boolean).map((x) => x[3]).join('\n'), lang);
	if (!code) return hlPre(result, '', null);
	let k = 0;
	const pre = h('pre', { class: 'hl rd' });
	pre.innerHTML = rows.map((l, i) => (m[i] ? `<span class="rdn">${escHtml(m[i][1])}</span>${m[i][2] === '\t' ? '  ' : m[i][2]}${code[k++]}` : escHtml(l))).join('\n');
	return pre;
}

/* ---------- diff ---------- */
function diffLines(a, b) {
	const A = a ? a.split('\n') : [], B = b ? b.split('\n') : [];
	if (A.length * B.length > 250000) return [...A.map((t) => ['d', t]), ...B.map((t) => ['a', t])];
	const dp = Array.from({ length: A.length + 1 }, () => new Uint16Array(B.length + 1));
	for (let i = A.length - 1; i >= 0; i--) for (let j = B.length - 1; j >= 0; j--) dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
	const out = []; let i = 0, j = 0;
	while (i < A.length && j < B.length) { if (A[i] === B[j]) { out.push(['c', A[i]]); i++; j++; } else if (dp[i + 1][j] >= dp[i][j + 1]) out.push(['d', A[i++]]); else out.push(['a', B[j++]]); }
	while (i < A.length) out.push(['d', A[i++]]); while (j < B.length) out.push(['a', B[j++]]);
	return out;
}
function diffEl(a, b, lang) {
	const rows = diffLines(a, b).slice(0, 600);
	const ha = lang && a ? hlLines(a, lang) : null, hb = lang && b ? hlLines(b, lang) : null;
	const box = h('div', { class: 'diff' + (ha || hb ? ' hl' : '') }, h('div', { class: 'diff-in' }, rows.map(([k, t]) => h('div', { class: k }, (k === 'a' ? '+ ' : k === 'd' ? '- ' : '  ') + t))));
	if (ha || hb) { // walk the rows through both sides, the same way diffLines did: c takes a line of each, d of a, a of b
		let i = 0, j = 0; const divs = box.firstChild.children;
		rows.forEach(([k], n) => {
			const html = k === 'd' ? ha?.[i] : hb?.[j];
			if (k !== 'a') i++; if (k !== 'd') j++;
			if (html != null) divs[n].innerHTML = escHtml(divs[n].textContent.slice(0, 2)) + html;
		});
	}
	return box;
}
function diffStat(a, b) { let add = 0, del = 0; for (const [k] of diffLines(a, b)) { if (k === 'a') add++; if (k === 'd') del++; } return `+${add} −${del}`; }

function detailFor(step) {
	const i = step.input || {}, out = [];
	const lbl = (t) => h('div', { class: 'lbl' + (String(t).includes('/') ? ' path' : '') }, t);
	if (step.thinking) return [h('div', { class: 'think' + (step.live ? ' live' : '') }, railEl('Fold this thought'), h('div', null, step.text))];
	if (step.memory) return step.memory.flatMap((m) => [lbl(m.name), h('div', { class: 'think' }, h('div', null, m.content || '(not shown)'))]);
	const lang = hlLangOf(i.file_path || i.notebook_path);
	if (step.name === 'Bash') out.push(lbl('Command'), hlPre(i.command || '', 'bash', null));
	else if (step.name === 'Edit') out.push(lbl(i.file_path || 'Edit'), diffEl(i.old_string || '', i.new_string || '', lang));
	else if (step.name === 'MultiEdit') { out.push(lbl(i.file_path || 'Edits')); for (const e of i.edits || []) out.push(diffEl(e.old_string || '', e.new_string || '', lang)); }
	else if (step.name === 'Write') out.push(lbl(i.file_path || 'New file'), diffEl('', i.content || '', lang));
	else if (step.name === 'TodoWrite') out.push(h('ul', { class: 'todo' }, (i.todos || []).map((t) => h('li', { class: t.status }, (t.status === 'completed' ? '✓ ' : t.status === 'in_progress' ? '▸ ' : '○ ') + (t.content || t.activeForm || '')))));
	else if (step.name === 'mcp__build__run_script') {
		const running = step.result == null;
		out.push(lbl('Script'), hlPre(String(i.code || '').trim(), 'javascript', clampAttrs('clamp')));
		if (step.subSteps?.length) out.push(lbl(`Tool calls${running ? ' so far' : ''} (${step.sub || 0})`), h('ul', { class: 'todo sublist' }, step.subSteps.map((x) => h('li', { class: x.err ? 'err' : null }, x.err ? '✕ ' : null, labelNodes(x, false, true)))));
	}
	else if (step.name === 'Task' || step.name === 'Agent') {
		// live while it runs: its actions as they happen, what it is saying, and the CLI's latest summary of it
		const running = step.result == null;
		out.push(lbl('Instructions'), h('div', clampAttrs('think clamp'), h('div', null, i.prompt || '')));
		if (step.subSteps?.length || step.subBuf) {
			out.push(lbl(`What it ${running ? 'is doing' : 'did'} (${step.sub || 0} step${step.sub === 1 ? '' : 's'})`));
			out.push(h('ul', { class: 'todo sublist' }, (step.subSteps || []).map((x) => h('li', { class: x.say ? 'say' : null }, x.say ? trunc(x.say, 400) : labelNodes(x, false, true))), step.subBuf ? h('li', { class: 'say live' }, trunc(step.subBuf.slice(-400), 400)) : null));
		}
		if (step.progressNote) out.push(lbl('Latest summary'), h('div', { class: 'think' }, h('div', null, step.progressNote)));
	}
	else out.push(lbl('Input'), hlPre(JSON.stringify(i, null, 2), 'json', null));
	if (step.result != null && step.name !== 'TodoWrite') out.push(lbl(step.isError ? 'Error' : 'Output'), step.name === 'Read' && !step.isError && step.result ? readOut(step.result, i.file_path) : h('pre', null, step.result || '(no output)'));
	return out;
}

/* ---------- rendering the log ---------- */
const newR = () => ({ target: null, group: null, steps: new Map(), live: null, think: null, activity: null, turnSince: null, lastCompact: null, thoughts: [], cards: new Map(), anas: new Map(), userIdx: 0, users: [], workingEl: null, progress: '', catching: true, sawResult: false, files: new Map(), fileSeq: 0 });
// R.target: when set, render() draws into that detached box instead of the chat (an older stretch, or a fresh copy built behind a cached one)
function resetRender() { app.R = newR(); $log.replaceChildren(); $log.removeAttribute('aria-busy'); endReset(); TC.reset(); }
// the clocks on the working line and the thinking step tick while something is happening
setInterval(() => { if (!app.R) return; if (app.R.workingEl) paintWorking(); if (app.R.think) { paintStep(app.R.think.step); if (app.R.group) paintGroup(app.R.group); } }, 1000);
const nearBottom = (px = 140) => endH() - $log.scrollTop - $log.clientHeight < px; // endH: a running glide's overhang is not more to read
function paintJump() { const b = $('jump'); b.hidden = app.stuck || !S.current || $log.scrollHeight <= $log.clientHeight + 4; if (b.hidden) b.classList.remove('glow'); }
// the fallback for a history that never finishes: show it after 3 s, unless it is still arriving (an event in the last 0.6 s), then up to 10 s
function revealLate() { if (app.R?.catching && Date.now() - S.lastBeat < 600 && Date.now() - S.openAt < 10_000) { S.revealT = setTimeout(revealLate, 300); return; } revealLog(); }
function revealLog() {
	clearTimeout(S.revealT); if (!$log.classList.contains('loading')) return;
	$log.classList.remove('loading'); inlineFiles.settle?.(); // untouched previews fold in all but the newest reply (js/inl-fold.js)
	if (document.documentElement.classList.contains('shine') && !matchMedia('(prefers-reduced-motion: reduce)').matches) $log.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: 'ease-out' });
}
// Where the page last left the pane while following the end (Ben, 2026-11-26: "the transcript jitters badly"). When the end gets
// SHORTER (the finished reply drawn a little shorter than its streamed drawing, a turn's steps folding, the working line going), the
// browser pulls scrollTop down during layout, before the page looks: everything on screen dropped at once, and a slide the last line
// had just started still drew it lower on top of that. From this the page can tell, and the drop slides down instead (glide(dy < 0)).
// Only while following: cleared when he reads up, and only as far as the transcript actually got shorter.
const END = { top: null, h: 0 };
// The end of the transcript as laid out (Ben, 2026-11-27: "still quite jumpy ... it sometimes jumps up and then glides down"). A
// running glide draws the newest lines BELOW where they sit, and a transform makes the pane's scrollable area taller: scrollHeight
// counts it. Following scrollHeight went past the real end by however far the slide still had to go (100 px and more while a fast
// reply streams); as the slide settled the area shrank back, the browser pulled the view down at once, endFrom() took that for the
// transcript getting shorter and slid everything down, and the next line slid it up again: up, snap, down, up, many times a reply.
// endH() is where the last block ends without any transform (offsetTop and offsetHeight ignore them), so the page follows the real
// end, the browser never has to pull the view back, and only a real change of length counts.
const logBase = () => ($log.offsetParent === $log ? 0 : $log.offsetTop + $log.clientTop); // offsetTop - logBase() = where a block sits in the transcript
function endH() {
	let el = $log.lastElementChild; while (el && !el.offsetParent) el = el.previousElementSibling; // display: none
	if (!el) return $log.scrollHeight;
	const h = el.offsetTop - logBase() + el.offsetHeight + (parseFloat(getComputedStyle(el).marginBottom) || 0) + (parseFloat(getComputedStyle($log).paddingBottom) || 0);
	return Math.min($log.scrollHeight, Math.ceil(h));
}
const endTop = () => Math.max(0, endH() - $log.clientHeight);
function endFrom() { const t = $log.scrollTop; if (END.top == null) return t; const shrink = Math.min(END.top - t, END.h - endH()); return shrink > 0.5 ? t + shrink : t; }
/* Each block slides by how far IT moved on screen (same day, same words). glide() used to slide everything on screen by the one
   distance the view moved. That is right when the transcript grows at its end, but when something ABOVE got shorter (the turn's
   steps folding as the reply starts, a thought closing), the blocks under it had not moved on screen at all: they were drawn that
   much higher and slid back down, the "jumps up and then glides down". endMark() records where each block on screen sits whenever
   the page leaves the pane at the end; the next follow() compares, so a block that did not move on screen does not slide. The
   working line and the card dock keep still this way too (they move with the end), unless they themselves moved.
   When the end gets shorter (the reply's cursor line going when it is done, the working line going when the turn ends), what is
   on screen glides down into the space it left (Ben, 2026-11-27, asked: "Glide down" rather than leaving the room blank). */
const GPOS = new WeakMap(), GEN = { n: 0 }; // GEN.n: the records of an earlier stretch at the end do not count
function endReset() { END.top = null; GEN.n++; }
function endMark() {
	END.top = $log.scrollTop; END.h = endH();
	const b = logBase(), top = $log.scrollTop - 40;
	for (let el = $log.lastElementChild; el; el = el.previousElementSibling) { if (!el.offsetParent) continue; const y = el.offsetTop - b; GPOS.set(el, { y, g: GEN.n }); if (y + el.offsetHeight < top) break; }
}
const marked = (el) => { const r = GPOS.get(el); return r && r.g === GEN.n ? r : null; };
function follow() { const from = endFrom(); $log.scrollTop = endTop(); glide($log.scrollTop - from); endMark(); }
function scrollDown(force) { if (force) app.stuck = true; if (app.stuck && (force || !app.held)) follow(); paintJump(); } // held: his finger is moving the chat (app.js); ↓, his send or an open still go
// Transcript glide (Ben, 2026-11-17: "not just fading in, but also animating pushing the lines up"). The view still jumps to the end at
// once, so the stuck-at-the-end logic is untouched; what was on screen is then drawn where it was and slides up (transform through
// the Web Animations API, `composite: add`, so a streaming reply's many small pushes add up to one smooth movement). An element that
// arrives or is swapped in (the streamed reply is replaced every 70 ms) takes over the glide still running on the one above it, so
// lines never overlap. Shine only; not under Reduce Motion, while history loads, just after opening a chat, or for jumps over 80 %.
// The curve is a spring that starts at rest (Ben, 2026-11-25, picked "C · Cascade" from workspace/pages/build-message-motion): springs
// add up linearly, so the stacked slides of a streaming reply move as ONE spring that every new line tops up, with no jolt in speed
// where a line arrives (the old fast-start curve kicked at each line, which read as stepping). Browsers without CSS linear() keep it.
const LINEAR_OK = typeof CSS !== 'undefined' && CSS.supports?.('transition-timing-function', 'linear(0, 1)');
function springEase(stiff, damp, total, steps = 48) { // a damped spring from rest at 0 to 1, sampled over `total` seconds as a linear() easing
	const pts = [0]; let x = 0, v = 0; const sub = 20, dt = total / steps / sub;
	for (let i = 1; i <= steps; i++) { for (let k = 0; k < sub; k++) { v += (stiff * (1 - x) - damp * v) * dt; x += v * dt; } pts.push(+x.toFixed(4)); }
	pts[pts.length - 1] = 1; return `linear(${pts.join(', ')})`;
}
const GLIDE = LINEAR_OK ? { ms: 480, ease: springEase(200, 27, 0.48), quietUntil: 0, until: 0 } : { ms: 260, ease: 'cubic-bezier(.2,.75,.25,1)', quietUntil: 0, until: 0 };
/* Cascade (same pick): each new block settles in from its own side. Your message grows from its corner and a turn's chip lifts in
   (CSS: `.log > .enter`, easings below as --ease-pop / --ease-settle), each tool step slides off the rail, and each new paragraph of
   a streaming reply lifts in as a unit (fxIn, fxCarry). Under Reduce Motion nothing moves: they fade in over 150 ms. */
const EASE = LINEAR_OK ? { settle: springEase(190, 20, 0.7), pop: springEase(230, 18, 0.7) } : { settle: 'cubic-bezier(.3,1.25,.6,1)', pop: 'cubic-bezier(.34,1.5,.64,1)' };
document.documentElement.style.setProperty('--ease-settle', EASE.settle); document.documentElement.style.setProperty('--ease-pop', EASE.pop);
const FX = { step: [[{ translate: '-10px 0', opacity: 0 }, { translate: '0 0', opacity: 1 }], 380, 'pop'], para: [[{ translate: '0 8px', scale: '.985', opacity: 0 }, { translate: '0 0', scale: '1', opacity: 1 }], 440, 'settle'] };
function fxIn(el, kind) {
	if (!el?.animate || app.R?.catching || $log.classList.contains('loading') || !document.documentElement.classList.contains('shine') || document.visibilityState !== 'visible') return;
	const [kf, ms, ez] = FX[kind], a = matchMedia('(prefers-reduced-motion: reduce)').matches ? el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 150, easing: 'linear' }) : el.animate(kf, { duration: ms, easing: EASE[ez] });
	a.id = 'fx';
}
// the streamed reply is drawn afresh every 70 ms: a paragraph still lifting in carries on in the new drawing from where it was,
// and a block the new drawing adds (a new paragraph, list, code block) lifts in. Call before `from` is replaced by `to`.
function fxCarry(from, to) {
	const n = from.children.length;
	for (let i = 0; i < Math.min(n, to.children.length); i++) for (const a of from.children[i].getAnimations()) if (a.id === 'fx' && a.playState === 'running') { const b = to.children[i].animate(a.effect.getKeyframes(), a.effect.getTiming()); b.id = 'fx'; b.startTime = a.startTime; }
	for (let i = n; i < to.children.length; i++) if (to.children[i].tagName !== 'BUTTON') fxIn(to.children[i], 'para'); // not the read-aloud / pin buttons a finished reply gains
}
// The streamed reply is replaced by a fresh drawing every 70 ms (and once more when it is done): the slide still running on it carries
// on in the new drawing from where it was (Ben, 2026-11-26: "long messages keep resetting the glide scroll on every line"). A reply
// shorter than the pane took it from the element above it (glide()), but a long one is the oldest thing on screen, so it had nothing
// above it to copy from: every redraw dropped the rest of its slide and the text snapped up, line after line. Call before `from` is
// replaced by `to`.
function glideCarry(from, to) {
	const r = GPOS.get(from); if (r) GPOS.set(to, r); // the redraw sits where the old drawing did
	for (const a of from.getAnimations()) if (a.id === 'glide' && a.playState === 'running') { const b = to.animate(a.effect.getKeyframes(), { duration: GLIDE.ms, easing: GLIDE.ease, composite: 'add' }); b.id = 'glide'; if (a.startTime != null) b.startTime = a.startTime; else b.currentTime = a.currentTime; }
}
const glideOk = () => document.documentElement.classList.contains('shine') && !matchMedia('(prefers-reduced-motion: reduce)').matches && document.visibilityState === 'visible';
// The end of the chat (the working line, then the dock of open question cards) is pinned to the bottom of the pane: when something
// arrives above it, it stays where it was on screen, so it is not slid (Ben, 2026-11-24: "when a question card is pinned at the
// bottom, the scroll glide makes the bottom jitter as new responses come in"; every streamed line used to shove the card down by
// that line's height and slide it back). Since 2026-11-27 that falls out of sliding each block by how far it moved on screen
// (endMark): the end moves with the view, so it did not move. It slides when it did (a card added to the dock moves the dock up).
// What slides up comes out from behind them (CSS).
function glide(dy) {
	const now = performance.now(), running = now < GLIDE.until;
	const ok = !app.R?.catching && !$log.classList.contains('loading') && now >= GLIDE.quietUntil && glideOk();
	if (!ok && !running) return;
	const b = logBase(), top = $log.scrollTop - Math.max(0, dy) - 40, lim = $log.clientHeight * 0.8;
	const tail = []; for (let el = $log.lastElementChild; el; el = el.previousElementSibling) { if (!el.offsetParent) continue; const y = el.offsetTop - b, r = marked(el); tail.push({ el, r, o: dy + (r ? r.y - y : 0) }); if (y + el.offsetHeight < top) break; }
	tail.reverse();
	if (running) for (let i = 1; i < tail.length; i++) { // newcomers inherit the glide of the element above
		const { el, r } = tail[i]; if (r || el.getAnimations().some((a) => a.id === 'glide')) continue;
		for (const a of tail[i - 1].el.getAnimations().filter((x) => x.id === 'glide' && x.playState === 'running')) { const c = el.animate(a.effect.getKeyframes(), { duration: GLIDE.ms, easing: GLIDE.ease, composite: 'add', id: 'glide' }); if (a.startTime != null) c.startTime = a.startTime; else c.currentTime = a.currentTime; c.id = 'glide'; } // startTime: currentTime would hold it a frame behind
	}
	if (!ok) return;
	// a block with a record moved by less than a pixel when its slide comes to 1 px: offsetTop is whole pixels, so that is rounding
	for (const { el, r, o } of tail) { if (Math.abs(o) <= (r ? 1 : 0.5) || Math.abs(o) >= lim) continue; const a = el.animate([{ transform: `translateY(${o}px)` }, { transform: 'translateY(0)' }], { duration: GLIDE.ms, easing: GLIDE.ease, composite: 'add' }); a.id = 'glide'; GLIDE.until = now + GLIDE.ms; }
}
// what stays at the end of the chat, after every message: the working line, then the dock of open question cards (qDock)
const dockOf = (box) => (box.lastElementChild?.classList.contains('qdock') ? box.lastElementChild : null);
function tailOf(box) { return app.R.workingEl?.parentNode === box ? app.R.workingEl : dockOf(box); }
/* ---------- message times (Ben, 2026-11-23: "show timestamps when hovering over a chat ... or all timestamps when hovering over
   the left bar"; every step too) ----------
   Everything render() draws, every step and each turn's chip carries data-at (ms) plus its time as text (data-ts on two lines,
   data-ts1 on one), and app.css shows it from ::before. Wide chat: in the left margin, one message on hover, all of them while the
   pointer is in the margin or on a left bar (the step rails, a reply's or quote's border). Narrow chat (a phone, a squeezed
   desktop): one message as a small pill on hover, or a tap on a touch screen; all of them as pills in place with the bar hover
   (desktop; Ben: no sliding there), or with a tap on that pill (Ben's pick: a leftward drag on a phone is the files pane's), which
   slides the messages left and shows the times in the space on the right, as Messages does. */
const TS_TIME = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const TS_WEEKDAY = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
const TS_DATE = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const TS_DATEY = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const tsDay0 = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
function tsLabel(ts, now = new Date()) {
	const d = new Date(ts), days = Math.round((tsDay0(now) - tsDay0(d)) / 864e5);
	const day = days <= 0 ? '' : days === 1 ? 'Yesterday' : days < 7 ? TS_WEEKDAY.format(d) : (d.getFullYear() === now.getFullYear() ? TS_DATE : TS_DATEY).format(d);
	return { time: TS_TIME.format(d), day };
}
function paintTs(el, now) { const { time, day } = tsLabel(+el.dataset.at, now); el.dataset.ts = day ? `${time}\n${day}` : time; el.dataset.ts1 = day ? `${day} ${time}` : time; }
function stamp(el, ts) { if (!el?.dataset || !(ts > 0) || el.dataset.at) return el; el.dataset.at = String(ts); paintTs(el); return el; }
// "Yesterday" has to move on at midnight in a page left open
let tsDayKey = tsDay0(new Date());
function tsRepaint() { const now = new Date(); if (tsDay0(now) === tsDayKey) return; tsDayKey = tsDay0(now); for (const el of $log.querySelectorAll('[data-at]')) paintTs(el, now); }
setInterval(tsRepaint, 5 * 60_000); document.addEventListener('visibilitychange', () => { if (!document.hidden) tsRepaint(); });
{
	const GUTTER = 84; // px: a margin wide enough to hold the times
	let colLeft = 0; // the message column's left edge, from the chat's left edge
	const measure = () => { const pad = parseFloat(getComputedStyle($log).paddingLeft) || 0; colLeft = Math.max(pad, ($log.clientWidth - 760) / 2); $log.classList.toggle('ts-gutter', colLeft >= GUTTER); };
	new ResizeObserver(measure).observe($log); measure();
	const narrow = () => !$log.classList.contains('ts-gutter'); const markDups = () => { let prev = ''; for (const el of $log.querySelectorAll('[data-at]')) { const m = String(Math.floor(+el.dataset.at / 6e4)); if (m === prev) el.dataset.dup = ''; else delete el.dataset.dup; prev = m; } }; // all-times view: only the first row of each minute keeps its time
	// slide: the phone's pinned view (narrow chat slides left, times on the right); the desktop hover shows them in place (Ben, 2026-11-23)
	const setAll = (on, slide = false) => { if (on && !$log.classList.contains('ts-all')) markDups(); $log.classList.toggle('ts-all', on); $log.classList.toggle('ts-slide', on && slide); };
	// desktop: the margin, or a left bar: a rail, or within a few px of an element's own left border
	const onBar = (e) => {
		const x = e.clientX - $log.getBoundingClientRect().left;
		if (x < colLeft) return true;
		if (e.target.closest?.('.rail')) return true;
		for (let el = e.target; el && el !== $log && el.nodeType === 1; el = el.parentElement) {
			const bw = parseFloat(getComputedStyle(el).borderLeftWidth) || 0;
			if (bw >= 2 && e.clientX - el.getBoundingClientRect().left <= bw + 6) return true; }
		return false;
	};
	let raf = 0, lastE = null, pinned = false; // pinned: all times switched on from the phone pill, off with the next tap
	// mouse only: a tap's compatibility mouse events would switch the pinned times straight off again
	$log.addEventListener('pointermove', (e) => {
		if (e.pointerType !== 'mouse' || pinned) return;
		lastE = e; if (raf) return;
		raf = requestAnimationFrame(() => {
			raf = 0; const ev = lastE; if (!ev) return;
			setAll(onBar(ev));
		});
	});
	$log.addEventListener('pointerleave', (e) => { if (e.pointerType !== 'mouse' || pinned) return; lastE = null; setAll(false); });
	// a tap on a touch screen (Ben, 2026-11-23): that message's time as a pill for 4 s (a second tap on the message hides it);
	// a tap on the pill shows every time until the next tap in the chat. A real button, so it can be tapped (a ::before cannot).
	let touch = false, onEl = null, onTimer = 0, actEl = null;
	const pill = h('button', { class: 'ts-pill', type: 'button', hidden: true, 'aria-label': 'Show every message time' });
	document.body.append(pill);
	const hideOne = () => { clearTimeout(onTimer); onEl = null; pill.hidden = true; };
	pill.addEventListener('click', (e) => { e.stopPropagation(); hideOne(); pinned = true; setAll(true, true); });
	$log.addEventListener('pointerdown', (e) => { touch = e.pointerType !== 'mouse'; }, { passive: true });
	$log.addEventListener('click', (e) => { // also: pin / read-aloud buttons show only on the tapped reply (phone) until another tap
		if (!touch) return;
		if (pinned) { pinned = false; setAll(false); return; }
		if (String(getSelection())) return;
		const el = e.target.closest?.('[data-at]'); if (!el || !$log.contains(el)) return;
		actEl?.classList.remove('showact'); const ac = e.target.closest('.prose.hasspeak'); actEl = ac && ac !== actEl ? ac : null; actEl?.classList.add('showact');
		const same = el === onEl; hideOne(); if (same) return; onEl = el;
		const r = el.getBoundingClientRect(), top = $log.getBoundingClientRect().top;
		pill.textContent = el.dataset.ts1;
		{ const bs = actEl === el ? [...el.querySelectorAll(':scope > .speak, :scope > .mpin, :scope > .mmore')] : []; pill.style.top = `${bs.length ? bs[0].getBoundingClientRect().top + 2 : Math.max(r.top - 11, top + 2)}px`; pill.style.right = `${Math.max(4, innerWidth - r.right + 6 + bs.reduce((w, b) => w + b.offsetWidth + 4, 0))}px`; } // with the buttons shown, the time sits in their row, left of them
		pill.hidden = false; onTimer = setTimeout(hideOne, 4000);
	});
	$log.addEventListener('scroll', () => { if (onEl) hideOne(); }, { passive: true });
	addEventListener('hashchange', () => { hideOne(); pinned = false; setAll(false); }); // another chat
}
function append(node) {
	if (app.R.ts && node?.nodeType === 1 && !node.classList.contains('group')) stamp(node, app.R.ts); // a turn's group is not stamped: its chip and steps are (addStep)
	if (app.R.target) { const t = tailOf(app.R.target); if (t) app.R.target.insertBefore(node, t); else app.R.target.append(node); return node; }
	const t = tailOf($log); if (t) $log.insertBefore(node, t); else $log.append(node);
	if (dockOf($log)) carrySoon(); // something new after a card's marker: Claude carried on (paintCarry)
	if (!app.R.catching) { node.classList?.add('enter'); scrollDown(); if (!app.stuck) glowJump(); }
	return node;
}
// A new message arriving while the reader is scrolled up flashes the ↓ button (restarts if one is still fading).
function glowJump() {
	const b = $('jump'); if (b.hidden) return;
	b.classList.remove('glow'); void b.offsetWidth; b.classList.add('glow');
}

// A turn's steps show as they happen and fold back into the one summary line when the turn is done (Sean, 2026-10-22). A tap on the chip while it runs is his choice and is kept.
function setOpen(g, open) { g.el.classList.toggle('open', open); g.stepsEl.hidden = !open; g.chip.setAttribute('aria-expanded', String(open)); }
function ensureGroup() {
	if (app.R.group) return app.R.group;
	closeLive();
	const g = { steps: [], running: true, auto: !app.R.catching };
	g.sum = h('span', { class: 'gsum' });
	g.stepsEl = h('div', { class: 'steps', hidden: true }, railEl('Fold these steps'));
	g.stepsEl._group = g;
	g.chip = h('button', { class: 'gchip', type: 'button', 'aria-expanded': 'false', onclick: (e) => { if (e.target.closest?.('[data-fp],[data-desk]')) return; g.userToggled = true; setOpen(g, !g.el.classList.contains('open')); } }, h('span', { class: 'gi' }), g.sum, h('span', { class: 'chev' }, '›'));
	g.thumbs = h('div', { class: 'gthumbs', hidden: true });
	g.follows = h('div', { class: 'gfollows', hidden: true }); // Follow toggles for work this turn started (followPill)
	g.el = h('div', { class: 'group running' }, g.chip, g.thumbs, g.follows, g.stepsEl);
	append(g.el);
	if (g.auto) setOpen(g, true);
	return (app.R.group = g);
}
function paintGroup(g) {
	const last = g.steps[g.steps.length - 1];
	const real = g.steps.filter((s) => !s.thinking).length;
	// running and open: the current step is on screen right under the chip, so the chip keeps a tally instead of repeating it
	g.sum.replaceChildren(...(g.running && last && !g.stepsEl.hidden ? [real ? `${real} step${real === 1 ? '' : 's'} so far` : 'Thinking'] : g.running && last ? [...labelNodes(last, last.result == null), app.R.progress && last.result == null ? ` · ${app.R.progress}` : ''] : summarize(g.steps)));
	g.el.classList.toggle('running', g.running);
	g.el.classList.toggle('done', !g.running && !g.steps.some((s) => s.isError));
	g.el.classList.toggle('err', !g.running && g.steps.some((s) => s.isError));
}
function closeGroup() { const g = app.R.group; if (!g) return; endThink(); g.running = false; app.R.progress = ''; paintGroup(g); if (g.auto && !g.userToggled) setOpen(g, false); app.R.group = null; for (const s of g.steps) slimStep(s); }
/* The line down the left of an open turn's steps, and of a thought, folds it when clicked (Ben, 2026-11-18: "thinking and
   nested calls should be collapsible in the transcript by clicking the left edge of the indent indicator"). The line itself
   is 2 px, so a transparent .rail a little wider than it sits over it and takes the click; it lights up on hover. */
function railEl(title) { return h('span', { class: 'rail', 'aria-hidden': 'true', title }); }
function railFold(rail) {
	const box = rail.parentElement;
	let head = null;
	if (box._group) { const g = box._group; g.userToggled = true; setOpen(g, false); paintGroup(g); head = g.chip; }
	else if (box.classList.contains('think')) { const step = box.closest('.step')?._step; if (!step) return; step.userToggled = true; step.opened = true; setDetail(step, false); head = step.head; }
	else if (box.classList.contains('subthink')) { box.classList.toggle('folded'); head = box; }
	// folding a long block from its bottom would leave the view somewhere unrelated: bring its header back on screen, and stop
	// following the end, or the next repaint would carry the view straight back down
	if (head) { const r = head.getBoundingClientRect(); if (r.top < 0 || r.bottom > innerHeight) { if (!box.classList.contains('subthink')) app.stuck = false; head.scrollIntoView({ block: 'nearest' }); paintJump(); } }
}
document.addEventListener('click', (e) => { const r = e.target.closest?.('.rail'); if (!r) return; e.preventDefault(); e.stopPropagation(); railFold(r); }, true);
function setDetail(step, open) {
	if (open && step.slim) loadStep(step); else if (open) step.detail.replaceChildren(...detailFor(step));
	step.detail.hidden = !open; step.head.setAttribute('aria-expanded', String(open));
	if (!open) slimStep(step);
}
/* A tool step's details, let go of and asked for again (Ben, 2026-11-19, after Safari reloaded build for using too much memory: "free
   a tool step's full input and output once it's drawn, and fetch them again when the step is expanded"). Once its turn is over, a
   folded step keeps only what its label needs (slimInput(): the top-level text fields, cut short, and an edit's +/- count) and the
   start of its output; the cache of opened chats keeps tool events the same way (slimEv()). Opening it asks the server for the
   rest (GET /api/sessions/:id/step?id=, from the server's log); folding it again lets go once more. Small steps are left whole. */
const SLIM_MIN = 2000, SLIM_KEEP = 300;
const LAUNCHED = 'Running in the background. Claude is told when it finishes and will report back here.';
function slimInput(name, i) {
	if (!i || typeof i !== 'object' || i._slim) return i;
	let size = 0; try { size = JSON.stringify(i).length; } catch {}
	if (size < SLIM_MIN) return i;
	const o = { _slim: true };
	for (const [k, v] of Object.entries(i)) {
		if (typeof v === 'string') o[k] = /(^|_)path$|^url$/.test(k) ? v.slice(0, 4000) : v.slice(0, SLIM_KEEP);
		else if (typeof v === 'number' || typeof v === 'boolean') o[k] = v;
	}
	if (name === 'Edit') o._stat = diffStat(i.old_string || '', i.new_string || '');
	else if (name === 'Write') o._stat = `+${String(i.content || '').split('\n').length}`;
	return o;
}
function slimEv(ev) {
	if (!ev || ev.slim) return ev;
	if (ev.t === 'tool_result') return typeof ev.text === 'string' && ev.text.length >= SLIM_MIN ? { ...ev, text: ev.text.slice(0, SLIM_KEEP), slim: true } : ev;
	if (ev.t === 'assistant' && ev.blocks?.some((b) => b.type === 'tool_use')) {
		let changed = false;
		const blocks = ev.blocks.map((b) => { if (b.type !== 'tool_use') return b; const input = slimInput(b.name, b.input); if (input === b.input) return b; changed = true; return { ...b, input }; });
		return changed ? { ...ev, blocks, slim: true } : ev;
	}
	return ev;
}
function slimStep(s) {
	if (s.slim || s.thinking || s.memory || !s.id || s.result == null || s.loading || !s.detail.hidden || s.g?.running) return;
	const input = slimInput(s.name, s.input), big = typeof s.result === 'string' && s.result.length >= SLIM_MIN;
	if (input === s.input && !big) return;
	s.input = input; if (big) s.result = s.result.slice(0, SLIM_KEEP); s.slim = true;
	s.detail.replaceChildren(); // what was drawn when it was open (a diff, a long output) goes too: opening draws it again
}
async function loadStep(step) {
	step.detail.replaceChildren(h('div', { class: 'lbl' }, 'Loading…'));
	if (step.loading) return; step.loading = true;
	const sid = S.current, r = app.R;
	try {
		const d = await api('GET', `/api/sessions/${sid}/step?id=${encodeURIComponent(step.id)}`);
		if (S.current !== sid || app.R !== r && !step.el.isConnected) return;
		step.input = d.input || {};
		if (d.result != null) { step.result = step.launched ? LAUNCHED : d.result || (d.images ? `(${d.images} image${d.images === 1 ? '' : 's'})` : ''); step.isError = Boolean(d.isError); }
		step.slim = false; step.loading = false;
		if (!step.detail.hidden) step.detail.replaceChildren(...detailFor(step)); else slimStep(step); // folded again while it loaded: let go at once
	} catch (e) { if (!step.detail.hidden) step.detail.replaceChildren(h('div', { class: 'lbl' }, e.message || 'Could not load this step.')); }
	finally { step.loading = false; }
}
function addStep(step) {
	const g = ensureGroup(); step.g = g;
	step.d = step.thinking ? { cat: 'think' } : step.memory ? describeMemory(step.memory) : describe(step.name, step.input);
	step.label = h('span', { class: 'sl' }); step.state = h('span', { class: 'sstate' });
	step.detail = h('div', { class: 'detail', hidden: true });
	step.head = h('button', { class: 'shead', type: 'button', 'aria-expanded': 'false', onclick: (e) => { if (e.target.closest?.('[data-fp],[data-desk]')) return; step.userToggled = true; setDetail(step, step.detail.hidden); } }, step.label, step.state, h('span', { class: 'chev' }, '›'));
	step.el = h('div', { class: 'step', 'data-step': step.id || null }, step.head, step.detail); // data-step: the tool use id (tests, inspecting)
	step.el._step = step;
	step.at ??= app.R.ts || (app.R.catching ? 0 : Date.now()); // live thinking has no event time of its own: it is happening now
	if (step.at) { stamp(step.el, step.at); if (!g.at) stamp(g.chip, (g.at = step.at)); }
	g.steps.push(step); g.stepsEl.append(step.el);
	if (!g.stepsEl.hidden) fxIn(step.el, 'step'); // slides off the rail (Cascade); folded steps stay still
	if (!step.thinking) app.R.thoughts = [];
	if (step.id) app.R.steps.set(step.id, step);
	if (!step.thinking && step.input) noteToolFile(step.name, step.input, step.el);
	if (step.name === 'Read' && step.input) toolThumb(g, step.input.file_path);
	paintStep(step); paintGroup(g);
	return step;
}
/* Media a step read (Ben, 2026-11-18: "When reading PNGs, videos, or any media file, show a thumbnail that can be clicked to
   expand"): a strip of small tiles under the turn's chip, so they show whether the steps are folded or open. Pictures as
   themselves, a PDF as its first page, a video as its first frame, audio as a ♪ tile; a tap opens the file viewer. A file that
   cannot be loaded (missing, refused) drops its tile. One tile per file a turn, at most THUMB_MAX. */
const THUMB_MAX = 12;
function toolThumb(g, p, cls = '') {
	const kind = typeof p === 'string' && p ? mediaKind(p) : null; if (!kind) return null;
	g.thumbed ||= new Set(); if (g.thumbed.has(p) || g.thumbed.size >= THUMB_MAX) return null; g.thumbed.add(p);
	const name = p.split(/[\\/]/).pop(), ext = (/\.([A-Za-z0-9]+)$/.exec(name)?.[1] || '').toUpperCase();
	const tile = h('button', { class: 'gthumb k-' + kind + cls, type: 'button', 'data-fp': p, 'data-tool': '', title: p + ' (open in the file viewer)', 'aria-label': 'Open ' + name });
	const gone = () => { tile.remove(); g.thumbed.delete(p); g.thumbs.hidden = !g.thumbs.childElementCount; };
	const raw = fileUrl(p, { raw: true });
	if (kind === 'image') { const img = h('img', { alt: name, loading: 'lazy', decoding: 'async', src: fileUrl(p, { raw: true, box: [84, 84, true] }) }); img.addEventListener('error', gone); tile.append(img); } // shrunk to the .gthumb tile
	else if (kind === 'pdf') { const img = h('img', { alt: name, loading: 'lazy', src: fileUrl(p) + '&page=1&w=320' }); img.addEventListener('error', gone); tile.append(img, h('span', { class: 'gtk' }, 'PDF')); }
	else if (kind === 'video') { // its first frame; nothing is asked for until the tile comes near the screen
		const v = h('video', { preload: 'none', muted: '', playsinline: '', tabindex: '-1' }); v.muted = true; v.addEventListener('error', gone);
		tile._load = () => { v.preload = 'metadata'; v.src = raw + '#t=0.1'; };
		if (inlObserver) inlObserver.observe(tile); else tile._load(); // a tile drawn off screen (an older stretch) is reported once it is placed
		tile.append(v, h('span', { class: 'gplay', 'aria-hidden': 'true' }, '▶'));
	}
	else { tile.append(h('span', { class: 'gbadge' }, '♪ ' + ext)); api('GET', fileUrl(p)).catch(gone); } // audio: only checked that it can be opened
	tile.append(h('span', { class: 'gcap' }, name));
	g.thumbs.append(tile); g.thumbs.hidden = false; return tile;
}
function describeMemory(memories) { const n = memories.length; return { cat: 'memory', done: `Recalled ${n} memor${n === 1 ? 'y' : 'ies'}:`, run: `Recalling ${n} memor${n === 1 ? 'y' : 'ies'}:`, obj: trunc(memories.map((m) => m.name).join(', '), 60) }; }
function paintStep(step) {
	step.label.replaceChildren(...labelNodes(step, !step.thinking && step.result == null, true));
	if ((step.name === 'Edit' || step.name === 'Write') && step.input) step.state.textContent = step.input._stat ? step.input._stat : step.name === 'Edit' ? diffStat(step.input.old_string || '', step.input.new_string || '') : `+${String(step.input.content || '').split('\n').length}`;
	step.el.classList.toggle('err', Boolean(step.isError));
}
// A running subagent's detail follows it: repainted on each of its actions, scrolled to the latest
function subDetail(p) { if (p.detail.hidden || p.slim) return; p.detail.replaceChildren(...detailFor(p)); const l = p.detail.querySelector('.sublist'); if (l) l.scrollTop = l.scrollHeight; }

/* Thinking as it happens (Sean, 2026-10-22). The text streams into the step when the API sends it; most of
   the time it is redacted and only a token estimate arrives, so the step still exists and says how long and
   how much. It folds to "Thought for 40s" when the block ends, unless the user opened it themselves. */
function startThink() {
	if (app.R.think) return app.R.think;
	const step = addStep({ thinking: true, text: '', result: '', live: true, since: Date.now(), tokens: 0 });
	return (app.R.think = { step, buf: '', timer: null });
}
function thinkText(piece) {
	const T = startThink(); T.buf += piece; T.step.text = T.buf;
	if (!T.step.opened) { T.step.opened = true; setDetail(T.step, true); }
	if (T.timer) return;
	T.timer = setTimeout(() => { T.timer = null; if (app.R.think !== T) return; const el = T.step.detail.querySelector('.think > div'); if (el) el.textContent = T.buf; scrollDown(); }, 90);
}
function endThink(text, meta) {
	const T = app.R.think; if (!T) return; app.R.think = null; clearTimeout(T.timer);
	const s = T.step; s.live = false; s.took = meta?.took ?? Date.now() - s.since; if (meta?.tokens) s.tokens = meta.tokens;
	s.text = typeof text === 'string' && text.trim() ? text : T.buf;
	if (!s.text.trim()) { s.el.classList.add('plain'); setDetail(s, false); } // redacted: nothing to open, the label is the record
	// a thought with text stays readable: it is the context for what comes next (Sean, 2026-10-23: a question card
	// arrived with its reasons folded away behind a chevron, and he had no idea why he was being asked)
	else { setDetail(s, s.userToggled ? !s.detail.hidden : true); app.R.thoughts.push(s.text); }
	paintStep(s); if (app.R.group) paintGroup(app.R.group);
}

function closeLive() { if (!app.R.live) return; if (!app.R.live.buf.trim()) app.R.live.el.remove(); else { app.R.live.el.classList.remove('live'); armTables(app.R.live.el); } app.R.live = null; } // a stream left as drawn (stopped, interrupted): its tables get their tools now (js/md-tables.js)
function liveText(piece) {
	app.R.thoughts = [];
	if (!app.R.live) { closeGroup(); const el = h('div', { class: 'prose live reply' }); if (!app.R.catching) stamp(el, Date.now()); append(el); app.R.live = { el, buf: '', timer: null }; }
	const L = app.R.live; L.buf += piece;
	if (L.timer) return;
	L.timer = setTimeout(() => { L.timer = null; if (app.R.live !== L) return; const fresh = md(L.buf, { live: true }); fresh.classList.add('live', 'reply'); stamp(fresh, +L.el.dataset.at); fxCarry(L.el, fresh); glideCarry(L.el, fresh); L.el.replaceWith(fresh); L.el = fresh; scrollDown(); }, 70);
}
/* Messages from other build chats (Ben, 2026-11-19: "messages from other build chats should be identifiable by which chat sent
   them ... colored with that sending chat's identicon color"; he picked the dashed style on docs/prototypes/peer-colors.html).
   The text Claude got starts with one header line naming the sending chat's id; the page shows its mark and title instead. */
const UUID_RE = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const PEER_HEAD = new RegExp(`^\\[(?:Message sent from another build chat (${UUID_RE}) via build tools|Background reply from build chat (?:"([^\\n]*)" )?(${UUID_RE}) )[^\\n]*\\]\\n?`);
function peerFrom(text) {
	const m = PEER_HEAD.exec(String(text || ''));
	if (!m) return null;
	const head = m[0], body = String(text).slice(head.length);
	// a reply whose chat narrated while it worked (lib/bgreply.mjs replyNote): the card shows its final answer, the narration folded
	// under it (Ben, 2026-11-30: the card showed "I'll start from the newest master" and the like as the reply)
	const nf = !m[1] && peerSplit(body);
	return { id: m[1] || m[3], title: m[2] || '', reply: !m[1], status: m[1] ? '' : /status: (\w+)/.exec(head)?.[1] || '', text: nf ? nf.final : body, earlier: nf ? nf.early : '' };
}
// the narration's head names its length, so the cut is exact even when the narration quotes the final-answer line
const PEER_SPLIT = /^\[What it wrote while it worked, before its final answer \((\d+) characters\):\]\n/, PEER_FINAL = '\n[Its final answer:]\n';
function peerSplit(body) {
	const m = PEER_SPLIT.exec(body); if (!m) return null;
	const at = m[0].length, end = at + Number(m[1]);
	return body.startsWith(PEER_FINAL, end) ? { early: body.slice(at, end), final: body.slice(end + PEER_FINAL.length) } : null;
}
const peerBubble = (pf) => h('div', { class: 'bubble mdb' }, md(pf.text), pf.earlier ? h('details', { class: 'peerearly' }, h('summary', null, 'What it wrote while it worked'), md(pf.earlier)) : null);
/* Messages build itself puts into the chat as user turns (status updates, updates on followed work, wake-ups, scheduled runs, "build
   restarted", the meeting's summary request; public/js/injected.js names them). Ben, 2026-11-19: "make status updates from build show
   in a different message color from Ben's messages"; 2026-12-11 (task board): "for status update from build, show 'not from ben'":
   never a bubble on his side. One compact muted row for all of them: the kind's icon, its label and "not from <name>", and one line
   saying what happened (the chat that changed, linked, and its state: finished, waiting for you, failed); folded, a tap, click, Enter
   or Space (a <details>) opens the full text. Claude gets the whole text; the bracketed lines meant only for Claude are not shown.
   The server tags them (ev.src, lib/chat.mjs); older transcripts are told by the text's lead (injected()). */
function sysRow(ev, inj, { first = false } = {}) {
	closeLive(); closeGroup();
	const extra = [ev.images?.length ? h('div', { class: 'imgs' }, ev.images.map((src) => h('a', { href: src, target: '_blank', 'data-pic': '' }, h('img', { src: tileSrc(src, 96), alt: 'attached image', loading: 'lazy' })))) : null, ev.files?.length ? h('div', { class: 'files' }, ev.files.map((f) => h(f.url ? 'a' : 'span', { class: 'fchip', href: f.url || null, target: f.url ? '_blank' : null }, fileTag(f.name), h('span', { class: 'fn' }, f.name)))) : null];
	const row = sysRowEl(inj, { uuid: ev.uuid, pinned: Boolean(ev.uuid && isPinned('msg', ev.uuid)), sessions: S.sessions, identicon, identColor, extra, flag: ev.midTurn ? deliveryFlag(ev.delivery) : null });
	if (ev.uuid && ev.text) msgMenu(row, ev, first);
	return append(row);
}
// the rewind / restore / fork sheet on a message: right-click, a long press on a touch screen (Ben, 2026-11-16: a plain tap does nothing)
const msgMenu = (el, ev, first) => longPressMenu(el, () => messageSheet(ev.uuid, ev.text, { first, command: ev.command }));
/* Following work another chat does (lib/follows.mjs; Ben, 2026-11-20: updates "should show in the chat the work came from", optional
   per start, off unless he chooses). A step that started work (send; before 2026-12-11 dispatch, new_chat with a message, send_message) gets a Follow
   toggle under its turn's chip, visible folded or open; its state comes from the chat's status (`follows`). An update arrives as a
   row in the build-status colour; Claude reads the same lines (hidden). */
const FOLLOW_STEP = /^mcp__buildctl__(send|dispatch|new_chat|send_message)$/;
const FOLLOWS = new Map(); // follow id -> record, from status.follows of the open chat
function followPill(step) {
	const m = /"follow":\s*\{\s*"id":\s*"([0-9a-f]{8})",\s*"on":\s*(true|false)/.exec(step.result || '');
	const g = step.g; if (!m || !g?.follows || g.follows.querySelector(`[data-follow="${m[1]}"]`)) return;
	const target = /"(?:chat|id)":\s*"([0-9a-f-]{36})"/.exec(step.result || '')?.[1] || null;
	const b = h('button', { class: 'fpill', type: 'button', 'data-follow': m[1], 'data-on': m[2], onclick: (e) => { e.stopPropagation(); followToggle(b); } });
	b._target = target; b._title = /"title":\s*"((?:[^"\\]|\\.)*)"/.exec(step.result || '')?.[1] || '';
	g.follows.append(b); g.follows.hidden = false; paintPill(b);
}
/* The chat a dispatch or new_chat started (Ben, 2026-11-29: "the dispatch tool call in the message transcript links to the chat it started";
   2026-11-30: new_chat too): a link under the turn's chip, beside its Follow toggle, so it shows folded or open. From the result's
   `started` block (lib/board.mjs result(), tools/build-mcp.mjs new_chat), read with a regex like followPill's; the chat's current title wins.
   2026-11-30 ("make sure that most of the inter chat tools link the relevant chat"): every buildctl tool about one other chat
   (send_message, get_reply, chat_status, get_chat_summary, follow_chat, rename/move/pin…) returns the same block as `linked`. */
const STARTED = /"(?:started|linked)":\s*\{\s*"id":\s*"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})",\s*"title":\s*("(?:[^"\\]|\\.)*"|null)/;
function chatPill(step) {
	const m = STARTED.exec(step.result || ''), g = step.g;
	if (!m || !g?.follows || g.follows.querySelector(`a[data-chat="${m[1]}"]`)) return;
	let title = ''; try { title = JSON.parse(m[2]) || ''; } catch {}
	const id = m[1], name = S.sessions.find((x) => x.id === id)?.title || title || 'the new chat';
	// just the chat's mark and title, in that chat's identicon colour (Ben, 2026-11-30: the "Open chat" words and › went; he picked
	// "Title in chat colour"); the whole pill is the link
	g.follows.prepend(h('a', { class: 'startedchat', href: '/#/s/' + id, 'data-route': '#/s/' + id, 'data-chat': id, title: 'Open ' + name, 'aria-label': 'Open ' + name, 'data-mark-c': id, style: `--pc:${identColor(id)}` }, identicon(id), h('span', { class: 'fpt' }, trunc(name, 50))));
	g.follows.hidden = false;
}
function paintPill(b) {
	const r = FOLLOWS.get(b.dataset.follow), on = r ? r.on && !r.ended : b.dataset.on === 'true';
	const title = r?.title || b._title || S.sessions.find((x) => x.id === (r?.target || b._target))?.title || 'this work';
	b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on));
	b.replaceChildren(h('span', { class: 'sw' }), h('span', { class: 'fpt' }, on ? 'Following updates' : r?.ended === 'closed' ? 'Finished' : 'Follow updates'), h('small', null, trunc(title, 50)));
	b.title = on ? 'Updates on this work (asking you, finished, merged, deployed, failed) come into this chat. Tap to stop.' : 'Tap to get this work\'s updates in this chat.';
}
function paintPills() { for (const b of $log.querySelectorAll('.fpill[data-follow]')) paintPill(b); chatNames($log, S.sessions); } // chips naming another chat follow its name (js/marks.js)
async function followToggle(b) {
	const id = b.dataset.follow, r = FOLLOWS.get(id), on = !(r ? r.on && !r.ended : b.dataset.on === 'true');
	try { const x = await api('PATCH', `/api/follows/${id}`, { on }); FOLLOWS.set(id, x); b.dataset.on = String(x.on); paintPill(b); toast(on ? 'Following: its updates come into this chat.' : 'Stopped following it.'); }
	catch (e) { fail(e); }
}
function noteFollows(st) { FOLLOWS.clear(); for (const r of st.follows || []) FOLLOWS.set(r.id, r); paintPills(); }
const FOLLOW_KIND = { asking: 'is asking you', failed: 'failed', finished: 'finished', now: 'followed' };
// an update on work this chat follows (lib/follows.mjs): the same row as build's other messages (sysRow)
function followRow(ev) {
	const items = (ev.items || []).map((i) => ({ title: i.title, project: i.project, chat: i.chat, state: stateOf(i.text), text: String(i.text || '') }));
	sysRow({}, { kind: 'follow', label: 'Build update', items, summary: items[0]?.title || '', body: '' });
}
// the chat's settings sheet: work it follows (lib/follows.mjs), each with Stop; nothing when it follows nothing
function followingBox(st) {
	const list = (st.follows || []).filter((r) => r.on && !r.ended);
	if (!list.length) return null;
	const box = h('div', { class: 'following' }, list.map((r) => h('div', { class: 'opt' }, r.target ? identicon(r.target) : null,
		h('span', { class: 'ol' }, h('b', null, S.sessions.find((x) => x.id === r.target)?.title || r.title || 'Waiting for its chat'), h('span', null, r.last ? trunc(r.last.text, 120) : { dispatch: 'dispatched', new_chat: 'new chat', send_message: 'message sent', manual: 'followed' }[r.tool] || '')),
		h('button', { class: 'btn sm', type: 'button', onclick: (e) => api('PATCH', `/api/follows/${r.id}`, { stop: true }).then(() => { e.target.closest('.opt').remove(); toast('Stopped following it.'); }, fail) }, 'Stop'))));
	return [h('h3', null, 'Following'), box];
}
function peerHead(pf) {
	const row = S.sessions.find((s) => s.id === pf.id);
	const title = row?.title || pf.title || (row ? 'Untitled chat' : 'Another chat');
	// the identicon and the title open the sender's chat (Ben, 2026-11-30: they replace the separate "Open chat ›" link); the
	// document's data-route handler switches in place, and ⌘/middle-click still opens a new tab from the plain href
	const go = (cls, label, kid) => h('a', { class: cls, href: '/#/s/' + pf.id, 'data-route': '#/s/' + pf.id, title: 'Open ' + title, 'aria-label': label }, kid);
	return h('div', { class: 'who' }, go('pi', 'Open ' + title, identicon(pf.id)), go('pt', null, h('b', null, title)),
		h('small', null, !pf.reply ? 'sent a message' : pf.status === 'replied' ? 'replied' : pf.status === 'failed' ? 'reply (did not finish)' : 'about its reply'));
}
function finalText(text, ref) {
	app.R.thoughts = [];
	if (app.R.live) { const fresh = build(text, ref); stamp(fresh, app.R.ts || +app.R.live.el.dataset.at || Date.now()); fxCarry(app.R.live.el, fresh); glideCarry(app.R.live.el, fresh); app.R.live.el.replaceWith(fresh); clearTimeout(app.R.live.timer); app.R.live = null; scrollDown(); if (!app.R.catching && !app.stuck) glowJump(); return; }
	closeGroup(); append(build(text, ref));
}
const reply = (el) => { el.classList.add('reply'); return el; }; const build = hooks.rebuildReply = (text, ref) => replyPin(speakBtn(inlineFiles(reply(md(hooks.spokenLayout?.(text, ref) ?? text))), ref, text), ref, text); // conversation mode's shown-only folds and Spoken button: js/spoken-view.js // Claude's own words in the chat: a thin rail in the chat's colour (app.css)

/* read aloud (Ben, 2026-11-16: "the ability to dictate any of Claude's last messages"): a speaker button on every finished reply and
   ⌃. for the last one. POST /api/voice/read answers one mp3 per sentence (the server reads the text from the session's own events and
   applies conversation mode's rules: markdown stripped, code and a --- section skipped); they are decoded and queued on one
   AudioContext, so a long reply starts after its first sentence. One reply at a time; the tap is the gesture that unlocks audio.
   With conversation mode on, the bar (voice.js) is told (voiceOutside) so the microphone treats it as Claude speaking: talking
   over it stops the reading (voice-read-stop) when "talk over Claude" is on. */
const RD = { ctx: null, out: null, gen: 0, srcs: new Set(), btn: null, ac: null, nextAt: 0 }; // out: the spoken-replies volume's gain node (js/speech-vol.js speechOut)
const SPK_SVG = iconSvg('speaker', 14);
const convoOutside = (on) => { try { $('convo').querySelector('iframe')?.contentWindow.voiceOutside?.(on); } catch {} };
function readStop() {
	RD.gen++; RD.ac?.abort(); RD.ac = null;
	for (const x of RD.srcs) { x.onended = null; try { x.stop(); } catch {} }
	RD.srcs.clear(); RD.nextAt = 0;
	if (RD.btn) { RD.btn.classList.remove('on'); RD.btn.setAttribute('aria-pressed', 'false'); RD.btn.title = 'Read aloud'; RD.btn = null; }
	convoOutside(false);
}
async function readAloud(btn) {
	const ref = btn?._ref; if (!ref || !S.current) return;
	if (RD.btn === btn) return readStop(); // the same button again: stop
	readStop();
	RD.ctx ||= new (window.AudioContext || window.webkitAudioContext)(); RD.ctx.resume().catch(() => {}); // in the tap that unlocks audio; the volume's gain node comes with js/speech-vol.js, loaded on first use (no boot request)
	const mine = RD.gen, ac = RD.ac = new AbortController(); RD.btn = btn;
	btn.classList.add('on'); btn.setAttribute('aria-pressed', 'true'); btn.title = 'Stop reading'; convoOutside(true);
	let chain = import('/js/speech-vol.js').then((m) => m.speechOut(RD), () => {}); // before the first sentence is decoded
	const play = (buf) => {
		if (mine !== RD.gen) return;
		const src = RD.ctx.createBufferSource(); src.buffer = buf; src.connect(RD.out || RD.ctx.destination);
		const at = Math.max(RD.ctx.currentTime + 0.03, RD.nextAt); RD.nextAt = at + buf.duration + 0.08;
		RD.srcs.add(src); src.onended = () => { RD.srcs.delete(src); if (mine === RD.gen && done && !RD.srcs.size) readStop(); }; src.start(at);
	};
	let done = false;
	try {
		const r = await fetch('/api/voice/read', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session: S.current, ...ref }), signal: ac.signal });
		if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `The server said ${r.status}.`);
		const rd = r.body.getReader(), dec = new TextDecoder(); let buf = '';
		for (;;) {
			const { value, done: end } = await rd.read(); if (end) break;
			buf += dec.decode(value, { stream: true });
			for (let i; (i = buf.indexOf('\n')) >= 0;) {
				const line = buf.slice(0, i); buf = buf.slice(i + 1); if (!line) continue;
				const m = JSON.parse(line); if (m.error) throw new Error(m.error);
				if (m.data) { const bytes = Uint8Array.from(atob(m.data), (c) => c.charCodeAt(0)); chain = chain.then(() => RD.ctx.decodeAudioData(bytes.buffer)).then(play); }
			}
		}
		await chain; done = true; if (mine === RD.gen && !RD.srcs.size) readStop();
	} catch (e) { if (mine === RD.gen) { readStop(); if (e.name !== 'AbortError') fail(e); } }
}
function speakBtn(box, ref, text) {
	if (!ref) return box;
	const b = h('button', { class: 'speak', type: 'button', title: 'Read aloud', 'aria-label': 'Read this message aloud', 'aria-pressed': 'false', html: SPK_SVG });
	b._ref = ref; b.addEventListener('click', (e) => { e.stopPropagation(); readAloud(b); });
	box.classList.add('hasspeak'); box.append(b); hooks.spokenReply?.(box, ref, text);
	return box;
}
// ⌃. reads the last reply aloud, or stops what is being read
function readLast() {
	if (RD.btn) return readStop();
	const all = $log.querySelectorAll('.speak'); const b = all[all.length - 1];
	if (b) readAloud(b); else toast('Nothing to read yet.');
}

// Why an API call is being retried, in words. `status` is the HTTP status, null for a connection error.
function retryWhy(a) {
	const why = { rate_limit: 'rate limited', overloaded: 'Anthropic is overloaded', server_error: 'server error', unknown: '', max_output_tokens: 'reply too long' }[a.error] ?? String(a.error || '').replace(/_/g, ' ');
	const code = a.status ? `HTTP ${a.status}` : a.status === null ? 'no response' : '';
	return why || code ? ` (${[why, code].filter(Boolean).join(', ')})` : '';
}
// The working line: the phase the CLI is in, with a clock on it, and the turn's own clock at the right.
function paintWorking() {
	if (app.R.older) return; if (app.R.live) $log.setAttribute('aria-busy', 'true'); else $log.removeAttribute('aria-busy'); // a reply streams. An older stretch drawn for the top of the chat has no working row of its own
	const st = S.status?.state;
	const busy = st === 'running' || st === 'requires_action';
	if (!busy) { app.R.workingEl?.remove(); app.R.workingEl = null; return; }
	if (!app.R.workingEl) { app.R.workingLabel = h('span', { class: 'wl' }); app.R.workingTime = h('span', { class: 'wt' }); app.R.workingEl = h('div', { class: 'working' }, h('span', { class: 'spark' }), app.R.workingLabel, app.R.workingTime, h('button', { class: 'stop', type: 'button', onclick: stop }, 'Stop')); { const box = app.R.target || $log, d = dockOf(box); if (d) box.insertBefore(app.R.workingEl, d); else box.append(app.R.workingEl); } if (!app.R.target) scrollDown(); }
	const last = app.R.group?.steps[app.R.group.steps.length - 1];
	const a = app.R.activity, now = Date.now();
	const ago = (since) => (since ? ` · ${fmtDur(now - since)}` : '');
	let label;
	if (st === 'requires_action') label = ['Waiting for you'];
	else if (a?.kind === 'retry') { const left = Math.ceil(Math.max(0, a.delayMs - (now - a.since)) / 1000); label = [`${left ? `Retrying in ${left}s` : 'Retrying'}, attempt ${a.attempt} of ${a.max}${retryWhy(a)}`]; }
	else if (a?.kind === 'hook') label = [`Running hook: ${a.name}${ago(a.since)}`];
	else if (a?.kind === 'compacting') label = [`Compacting the chat${ago(a.since)}`];
	else if (app.R.think) label = labelNodes(app.R.think.step, true);
	else if (app.R.live) label = ['Writing'];
	// a tool still running outranks "waiting": the main model cannot be calling the API before its tool returns,
	// so a `requesting` seen then is a subagent's call (the status frame carries no parent id)
	else if (last && last.result == null) label = [...labelNodes(last, true), app.R.progress ? ` · ${app.R.progress}` : ''];
	else if (a?.kind === 'requesting') label = [`Waiting for Claude${ago(a.since)}`];
	else label = ['Working'];
	app.R.workingLabel.replaceChildren(...label);
	app.R.workingTime.textContent = app.R.turnSince ? fmtDur(now - app.R.turnSince) : '';
}

function render(ev) {
	app.R.ts = ev.ts || 0; if (!app.R.catching) window.buildTaps?.live?.(ev); if (ev.cid) hooks.sentArrived?.(ev); // when it happened (server: View.emit / normalize), for the message times (stamp()); buildTaps: the open chat's sounds (js/chat-sounds.js), when on
	try { renderEv(ev); } finally { app.R.ts = 0; }
}
function renderEv(ev) {
	if (ev.t === 'assistant' && !app.R.catching && filesShown()) filesSoon(); // a reply's links join the list
	switch (ev.t) {
		case 'user': {
			closeLive(); closeGroup(); app.R.thoughts = []; app.R.said = ''; if (ev.midTurn) TC.midTurn(); else TC.newTurn(); // a word typed into the running turn is not a new turn: the checklist stays docked, marked as from before it
			const first = app.R.userIdx++ === 0, q = !ev.qt && quickThought(ev.text); if (q) ev = { ...ev, text: q.text, qt: q.qt }; // a Quick thought: his words alone and its marks (qtLine); the server sends it so, an older event is read by the text's lead
			app.R.users.push({ uuid: ev.uuid, text: ev.text || '', first, command: ev.command, images: ev.images?.length || 0, files: ev.files?.length || 0 }); // for the Esc Esc rewind picker
			// a message another build chat sent (buildctl send_message / send_message_with_reply, or a background reply): its header line
			// becomes the sender's mark and name, and the message takes the SENDER's identicon colour (peerFrom(); app.css .user.fromchat)
			const pf = peerFrom(ev.text), inj = !pf && injected(ev.text, ev.src, ev.srcChats);
			// build's own message (status update, wake-up, scheduled run …): its own compact row, never a bubble on his side (sysRow)
			if (inj && inj.kind !== 'chat') { if (inj.kind === 'compact') { closeLive(); closeGroup(); append((app.R.lastCompact = compactRow(null, { asked: inj.body })).el); } else sysRow(ev, inj, { first }); if (!app.R.catching) scrollDown(false); break; } // a /compact message is the compaction's own row (js/sysmsg.js compactRow)
			const fc = inj?.kind === 'chat'; // another chat's message with no header of its own (new_chat's first message): a peer card all the same
			// Another chat's message or reply is Claude's writing, so it is Markdown like Claude's own replies (Ben, 2026-11-30: a peer reply showed
			// its table, bold and list as raw text). His own messages stay plain text.
			const bubble = !ev.text ? null : pf ? peerBubble(pf) : fc ? h('div', { class: 'bubble mdb' }, md(inj.body)) : h('div', { class: 'bubble' }, ev.text);
			// A plain tap or click does nothing now, so text can be selected and a stray tap opens no sheet (Ben, 2026-11-16). The
			// rewind / restore / fork sheet: right-click, a long press on a touch screen, or Esc Esc for the picker.
			if (bubble) msgMenu(bubble, ev, first);
			append(h('div', { class: (pf || fc ? 'user fromchat' : 'user') + (ev.uuid && isPinned('msg', ev.uuid) ? ' pinnedmsg' : ''), 'data-uuid': ev.uuid || null, 'data-pin': ev.uuid || null, 'data-mark-c': pf ? pf.id : null, style: pf ? `--pc:${identColor(pf.id)}` : fc ? '--pc:var(--muted)' : null }, pf ? peerHead(pf) : fc ? h('div', { class: 'who' }, h('b', null, 'From another chat'), h('small', { class: 'smnf' }, `· ${NOT_FROM} ${SITE.userName}`)) : null, ev.images?.length ? h('div', { class: 'imgs' }, ev.images.map((src) => h('a', { href: src, target: '_blank', 'data-pic': '' }, h('img', { src: tileSrc(src, 96), alt: 'attached image', loading: 'lazy' })))) : null, ev.files?.length ? h('div', { class: 'files' }, ev.files.map((f) => h(f.url ? 'a' : 'span', { class: 'fchip', href: f.url || null, target: f.url ? '_blank' : null }, fileTag(f.name), h('span', { class: 'fn' }, f.name), f.pages ? h('small', null, `${f.pages} page${f.pages === 1 ? '' : 's'}`) : null))) : null, ev.qt ? qtLine(ev.qt, { sessions: S.sessions, identicon, identColor }) : null, bubble, ev.midTurn ? deliveryFlag(ev.delivery) : null));
			if (!app.R.catching) scrollDown(!pf && !fc); // a peer's, a build note's or a wake-up's arrival does not pull a reader to the end; his own send sets stuck in submit()
			break;
		}
		case 'assistant':
			if (ev.needsLogin) { loginCard(); break; }
			// Claude Code speaking in the model's place (a rate limit, say): an error, not a reply
			if (ev.synthetic) { closeLive(); closeGroup(); for (const b of ev.blocks) if (b.type === 'text') append(h('div', { class: 'note bad' }, b.text)); break; }
			for (const b of ev.blocks) {
				if (ev.parent) {
					// a subagent's step: its actions and what it says, kept on the parent step and shown in its detail
					const p = app.R.steps.get(ev.parent); if (!p) continue;
					if (b.type === 'tool_use') { p.sub = (p.sub || 0) + 1; (p.subSteps ||= []).push({ id: b.id, d: describe(b.name, b.input) }); }
					else if (b.type === 'text' && b.text.trim()) { (p.subSteps ||= []).push({ say: b.text }); p.subBuf = ''; }
					else continue;
					if (p.subSteps.length > 80) p.subSteps.shift();
					paintStep(p); if (app.R.group) paintGroup(app.R.group); subDetail(p);
					continue;
				}
				if (b.type === 'text') { endThink(); if (b.text.trim()) app.R.said = b.text; finalText(b.text, ev.uuid ? { uuid: ev.uuid, block: ev.blocks.filter((x) => x.type === 'text').indexOf(b) } : null); }
				else if (b.type === 'thinking') {
					// `took`/`tokens` come from the server when it saw the block happen, so a reload reads like the live view
					if (app.R.think) endThink(b.text, b);
					else { const s = addStep({ thinking: true, text: b.text, took: b.took, tokens: b.tokens, result: '' }); if (b.text.trim()) { setDetail(s, true); app.R.thoughts.push(b.text); } else s.el.classList.add('plain'); }
				}
				else if (b.type === 'tool_use' && TC.use(b)) endThink(); /* the turn's checklist and recap cards (js/turn-cards.js) */ else if (b.type === 'tool_use' && !['AskUserQuestion', 'ExitPlanMode', 'ToolSearch', 'mcp__build__request_secret', ...TURN_CARD_TOOLS].includes(b.name)) {
					endThink();
					const s = addStep({ id: b.id, name: b.name, input: b.input, result: null, slim: Boolean(b.input?._slim) });
					// a subagent opens itself while it runs, so what it is doing is on screen without a tap
					if ((b.name === 'Task' || b.name === 'Agent') && !app.R.catching) { s.auto = true; setDetail(s, true); }
				}
			}
			break;
		case 'tool_result': {
			// inside a script: only whether the call failed (or was denied) is shown, on its row
			if (ev.parent) { const p = app.R.steps.get(ev.parent); const x = ev.isError && p?.subSteps?.find((y) => y.id === ev.id); if (x) { x.err = true; subDetail(p); } break; }
			if (TC.result(ev)) break; const step = app.R.steps.get(ev.id); if (!step) break;
			step.result = ev.text || (ev.images ? `(${ev.images} image${ev.images === 1 ? '' : 's'})` : ''); step.isError = ev.isError;
			if (/running in background/i.test(step.result)) step.bg = true;
			// an async subagent "finishes" the instant it is launched, and its result is harness chatter meant for Claude
			if (/Async agent launched/i.test(step.result)) { step.launched = true; step.result = LAUNCHED; }
			if (ev.isError && /tapped Deny|request was cancelled|doesn't want to proceed/i.test(step.result)) step.blocked = true;
			if (ev.slim) step.slim = true; // a slim copy from the cache: the rest is asked for when it is opened
			if (!ev.isError && /^mcp__buildctl__/.test(step.name || '')) chatPill(step);
			if (!ev.isError && FOLLOW_STEP.test(step.name || '')) followPill(step); else if (!ev.isError && DESK_TOOL.test(step.name || '')) deskShot(step, toolThumb); // js/desk-host.js
			app.R.progress = ''; paintStep(step); if (app.R.group) paintGroup(app.R.group);
			if (step.auto && !step.userToggled) setDetail(step, false);
			else if (!step.detail.hidden && !step.slim) step.detail.replaceChildren(...detailFor(step));
			slimStep(step); // a result arriving after its turn was closed
			break;
		}
		case 'delta':
			if (ev.parent) { const p = app.R.steps.get(ev.parent); if (p) { p.subBuf = (p.subBuf || '') + ev.text; p.subTimer ||= setTimeout(() => { p.subTimer = null; subDetail(p); }, 150); } break; }
			if (ev.kind === 'text') { endThink(); liveText(ev.text); } else if (ev.text) thinkText(ev.text); else startThink();
			break;
		case 'thinking_tokens': { const T = startThink(); if (ev.tokens) T.step.tokens = ev.tokens; paintStep(T.step); if (app.R.group) paintGroup(app.R.group); break; }
		case 'progress': if (ev.parent) break; app.R.progress = `${Math.round(ev.seconds)}s`; if (app.R.group) paintGroup(app.R.group); break;
		case 'activity': app.R.activity = ev.kind ? ev : null; if (ev.kind === 'requesting' || ev.kind === 'compacting') endThink(); break;
		case 'memory': addStep({ memory: ev.memories, result: '' }); break;
		case 'delivery': { const f = ev.uuid && $log.querySelector(`:is(.user, .sysmsg)[data-uuid="${CSS.escape(ev.uuid)}"] > .flag`); if (f) f.replaceWith(deliveryFlag(ev.state)); break; }
		case 'result':
			closeLive(); closeGroup(); TC.settle(); app.R.activity = null; app.R.turnSince = null; app.R.sawResult = true;
			if (ev.isError && ev.text && !/· Please run \/login\s*$/.test(ev.text)) append(h('div', { class: 'note bad' }, trunc(ev.text, 400))); // that one is the Sign in card
			else if (ev.errors?.length) append(h('div', { class: 'note bad' }, trunc(ev.errors.join(' · '), 600)));
			if (!app.R.catching && document.visibilityState === 'visible') seen(); if (!app.R.catching && !ev.preempted) announce(ev.isError ? (ev.text || ev.errors?.length ? 'Claude stopped with an error.' : 'Claude stopped.') : { reply: app.R.said }); // screen readers, once per live turn
			break;
		case 'follow': followRow(ev); break;
		case 'permission': permissionCard(ev); break;
		case 'permission_analysis': permAnalysis(ev); break;
		case 'question': questionCard(ev); break;
		case 'secret': secretCard(ev); break;
		case 'plan': planCard(ev); break;
		case 'resolved': qResolved(ev); break;
		case 'compact': {
			// one folded row for a compaction's boundary and its summary (js/sysmsg.js compactRow): live they are two events, from disk one
			closeLive(); closeGroup();
			const kids = [...(app.R.target || $log).children].filter((k) => k !== app.R.workingEl);
			const c = compactRow(app.R.lastCompact && kids[kids.length - 1] === app.R.lastCompact.el ? app.R.lastCompact : null, ev);
			if (c !== app.R.lastCompact) { append(c.el); app.R.lastCompact = c; }
			break;
		}
		case 'peer': closeLive(); closeGroup(); append(h('div', { class: 'peer' }, h('div', { class: 'flag' }, `From chat ${ev.from}`), h('div', { class: 'bubble mdb' }, md(ev.text)))); break;
		case 'taskdone': {
			// a background task reporting back; Claude gets the same text and will say what it makes of it
			closeLive();
			const body = ev.result ? h('div', { class: 'think', hidden: true }, h('div', null, ev.result)) : null;
			const word = ev.status === 'completed' ? '' : ev.status === 'failed' ? ' (failed)' : ` (${ev.status})`;
			append(h('div', { class: 'note' + (ev.status === 'failed' ? ' bad' : '') }, `In the background: ${ev.summary || `task ${ev.taskId || ''}`}${word}`, body ? [' · ', h('button', { class: 'tapword', type: 'button', onclick: () => { body.hidden = !body.hidden; } }, 'what it reported')] : null, body));
			break;
		}
		case 'takeover': { closeLive(); closeGroup(); const btn = h('button', { class: 'btn go', type: 'button', onclick: async () => { btn.disabled = true; btn.textContent = 'Taking over…'; try { await api('POST', `/api/sessions/${S.current}/takeover`, {}); btn.textContent = 'Taken over'; } catch (e) { btn.disabled = false; btn.textContent = 'Take it over here'; fail(e); } } }, 'Take it over here');
			append(h('div', { class: 'card' }, h('div', { class: 'ct' }, 'Running in the background'), h('div', { class: 'why' }, ev.text, ' Taking over stops the background copy (its chat is kept) and sends your message here.'), h('div', { class: 'row' }, btn))); break; }
		case 'note': closeLive(); append(h('div', { class: 'note' + (ev.pre ? ' pre' : '') + (ev.bad ? ' bad' : '') }, localTimes(ev))); break; // localTimes: reset times in this page's zone (lib/local-times.mjs)
		case 'echo': echoRow(sysRow({}, echoInj(ev)), ev, S.current); break; // Claude's own voice, dropped (js/sysmsg.js)
		case 'error': closeLive(); closeGroup(); append(h('div', { class: 'note bad' }, ev.text)); break;
		case 'task': if (ev.kind === 'task_notification' && ev.status && !app.R.catching) { /* shown through the background bar */ } if (ev.toolUseId && ev.summary) { const p = app.R.steps.get(ev.toolUseId); if (p) { p.progressNote = ev.summary; paintStep(p); subDetail(p); } } break;
		case 'init': if (!app.R.older) S.commands = ev.commands || []; break; // an older stretch's init is history, not the current process
		case 'models': if (ev.models?.length) S.models = ev.models; break;
		case 'show': if (!app.R.catching && /^[0-9a-f-]{36}$/i.test(ev.id || '')) goHash(`#/s/${ev.id}`); break; // show_chat (lib/voice.mjs): this chat asked to show another (no history entry: core.js goHash)
		case 'suggest': if (!app.R.older && !app.R.target) paintSuggests(ev.items || []); break; // from the public link (lib/share.mjs)
	}
	paintWorking();
}

return { describe, hlLangOf, hlPre, diffEl, newR, resetRender, nearBottom, paintJump, revealLate, revealLog, END, endFrom, endTop, endMark, endReset, GEN, follow, scrollDown, GLIDE, dockOf, append, glowJump, setOpen, closeGroup, railEl, railFold, setDetail, slimEv, paintStep, startThink, thinkText, closeLive, liveText, peerFrom, noteFollows, followingBox, RD, readStop, readLast, paintWorking, render };
}
