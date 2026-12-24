/* Public view of one shared chat (lib/share.mjs). Runs in a CSP sandbox with an opaque origin: no cookies, no storage, and
   build's own API is cross-origin to it. Polls /s/<token>/data for what is new and draws it read-only, with build's own
   transcript code (the block copied from app.js or js/*.js below: step labels, turn summaries, diffs, colours, maths) and build's own
   stylesheet, so it reads like the chat in build. With suggestions on for the link, a box at the foot sends one for Ben to
   approve (POST /s/<token>/suggest); this tab remembers its own and shows whether each is waiting, sent or not sent. */
'use strict';
const TOKEN = location.pathname.split('/')[2] || '';
const BASE = `/s/${TOKEN}`;
const $ = (id) => document.getElementById(id);
function h(tag, attrs, ...kids) {
	const el = document.createElement(tag);
	for (const [k, v] of Object.entries(attrs || {})) {
		if (v == null || v === false) continue;
		if (k === 'class') el.className = v;
		else if (k === 'html') el.innerHTML = v;
		else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
		else el.setAttribute(k, v === true ? '' : v);
	}
	for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
	return el;
}
const base = (p) => String(p || '').split('/').filter(Boolean).pop() || String(p || '');
const trunc = (s, n) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const railEl = () => null; // build's fold-by-the-line control: not here
marked.setOptions({ gfm: true, breaks: true });
// pictures from anywhere but data: lose their address inside DOMPurify's inert document, before they could start loading here
DOMPurify.addHook('afterSanitizeAttributes', (node) => {
	if (node.nodeName === 'IMG' && !/^data:image\//i.test(node.getAttribute('src') || '')) { node.removeAttribute('src'); node.removeAttribute('srcset'); }
});

// a public link has no desktops to open: the copied summary's desktop links are left out here (js/desk-host.js deskLinks)
const deskLinks = () => [];

// js/tabkeys.js's clampAttrs (2026-12-14): a clamped block that opens by click, Enter or Space
function clampAttrs(cls) {
	const flip = (el) => { el.classList.toggle('clamp'); el.setAttribute('aria-expanded', String(!el.classList.contains('clamp'))); };
	return { class: cls, role: 'button', tabindex: '0', 'aria-expanded': 'false', onclick: (e) => flip(e.currentTarget), onkeydown: (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) { e.preventDefault(); flip(e.currentTarget); } } };
}
/* ===== copied verbatim from app.js or js/*.js (build's own transcript code); keep in step with it ===== */
const escHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const TEX_INLINE = /^(?:\$\$(?!\$)((?:\\[\s\S]|[^\\$])+?)\$\$|\$(?![\s$])((?:\\.|[^\\\n$"`])+?)(?<![\s\\])\$(?![\w$])|\\\(([\s\S]+?)\\\)|\\\[([\s\S]+?)\\\])/;
const TEX_BLOCK = /^(?:\$\$\n?((?:\\[\s\S]|[^\\$])+?)\n?\$\$|\\\[\n?([\s\S]+?)\n?\\\])[ \t]*(?:\n+|$)/;
const texHtml = (t) => `<span data-tex="${escHtml(t.text)}"${t.display ? ' data-disp="1"' : ''}>${escHtml(t.raw.trim())}</span>`;
marked.use({
	renderer: { code({ text, lang }) { const l = /^[\w+#.-]{1,30}/.exec(String(lang || '').trim())?.[0] || ''; return `<pre><code${l ? ` data-lang="${escHtml(l)}"` : ''}>${escHtml(text)}</code></pre>\n`; } },
	extensions: [
		{ name: 'texBlock', level: 'block', start(src) { const m = /(?:^|\n)(?:\$\$|\\\[)/.exec(src); return m ? m.index + (m[0][0] === '\n' ? 1 : 0) : undefined; },
			tokenizer(src) { const m = TEX_BLOCK.exec(src); if (m) return { type: 'texBlock', raw: m[0], text: (m[1] ?? m[2]).trim(), display: true }; },
			renderer(t) { return `<p>${texHtml(t)}</p>\n`; } },
		{ name: 'tex', level: 'inline',
			start(src) { for (let i = src.search(/[$\\]/); i >= 0 && i < src.length;) { if ((src[i] === '\\' ? /^\\[(\[]/.test(src.slice(i, i + 2)) : (i === 0 || /[\s([{>*_~|"'—–,;:=-]/.test(src[i - 1]))) && TEX_INLINE.test(src.slice(i))) return i; const n = src.slice(i + 1).search(/[$\\]/); if (n < 0) return undefined; i += n + 1; } return undefined; },
			tokenizer(src) { const m = TEX_INLINE.exec(src); if (m) return { type: 'tex', raw: m[0], text: (m[1] ?? m[2] ?? m[3] ?? m[4]).trim(), display: m[1] != null || m[4] != null }; },
			renderer: texHtml },
	],
});
function prettify(box, live) {
	if (window.hljs) for (const c of box.querySelectorAll('pre > code[data-lang]')) {
		const lang = c.dataset.lang.toLowerCase(), text = c.textContent;
		if (text.length > (live ? 20_000 : 200_000) || !hljs.getLanguage(lang)) continue;
		try { c.innerHTML = hljs.highlight(text, { language: lang, ignoreIllegals: true }).value; c.classList.add('hl'); } catch {}
	}
	for (const pre of box.querySelectorAll('pre')) { const l = pre.firstElementChild?.dataset?.lang; if (l) pre.dataset.lang = l; }
	if (window.katex) for (const el of box.querySelectorAll('[data-tex]')) {
		const disp = el.dataset.disp === '1';
		try { katex.render(el.dataset.tex, el, { displayMode: disp, throwOnError: false, strict: 'ignore', trust: false, maxExpand: 500 }); el.classList.add(disp ? 'mathd' : 'mathi'); } catch {}
	}
}

const fmtDur = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); if (s < 60) return `${s}s`; const m = Math.floor(s / 60); if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`; return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`; };
const fmtTokens = (n) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n));
// Claude Code's memory lives in ~/.claude/projects/<project>/memory/: a write there is a memory, not a file (Sean, 2026-10-22)
const MEMORY_PATH = /\/\.claude\/projects\/[^/]+\/memory\/([^/]+)$/;
const memorySlug = (p) => { const m = MEMORY_PATH.exec(p || ''); return m ? m[1].replace(/\.md$/, '') : null; };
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
	if (d.obj) out.push(' ', d.obj.code ? h('code', null, d.obj.code) : link && typeof d.desk === 'string' ? h('span', { class: 'sfp sdesk', 'data-desk': d.desk, title: 'Open it beside the chat' }, d.obj) : link && typeof d.fp === 'string' && d.fp ? h('span', { class: 'sfp', 'data-fp': d.fp, 'data-tool': '', title: d.fp + ' (open in the file viewer)' }, d.obj) : d.obj);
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
function describeMemory(memories) { const n = memories.length; return { cat: 'memory', done: `Recalled ${n} memor${n === 1 ? 'y' : 'ies'}:`, run: `Recalling ${n} memor${n === 1 ? 'y' : 'ies'}:`, obj: trunc(memories.map((m) => m.name).join(', '), 60) }; }
/* ===== end of copied code ===== */

/* ----- markdown as build draws it, without its links into the file viewer (local paths are plain text here) ----- */
function md(text, opts = {}) {
	const box = h('div', { class: 'prose', html: DOMPurify.sanitize(marked.parse(String(text || '')).replace(/<input (checked="" )?disabled="" type="checkbox"> ?/g, (_, c) => `<span data-task="${c ? 1 : 0}" role="img" aria-label="${c ? 'Done' : 'Not done'}"></span>`), { FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select', 'iframe', 'object', 'embed', 'video', 'audio', 'source', 'picture', 'link', 'meta', 'base', 'svg', 'math'], FORBID_ATTR: ['style', 'id', 'name', 'class', 'srcset', 'ping', 'background', 'poster'] }) });
	for (const img of box.querySelectorAll('img')) if (!img.getAttribute('src')) img.replaceWith(h('span', { class: 'nolink' }, img.getAttribute('alt') || 'image'));
	for (const a of box.querySelectorAll('a')) {
		const href = a.getAttribute('href') || '';
		if (/^(https?:|mailto:)/i.test(href)) { a.target = '_blank'; a.rel = 'noopener noreferrer nofollow'; }
		else { const s = h('span', { class: 'nolink', title: href }); s.append(...a.childNodes); a.replaceWith(s); }
	}
	prettify(box, opts.live);
	for (const t of box.querySelectorAll('table')) { const w = h('div', { class: 'tablewrap' }); t.replaceWith(w); w.append(t); }
	for (const pre of box.querySelectorAll('pre')) { const wrap = h('div', { class: 'codewrap' }); pre.replaceWith(wrap); wrap.append(pre); wrap.append(h('button', { class: 'copy', type: 'button', onclick: (e) => { const t = pre.querySelector('code')?.textContent || ''; (navigator.clipboard?.writeText(t) || Promise.reject()).then(() => { e.target.textContent = 'Copied'; }, () => { e.target.textContent = 'Select to copy'; }); setTimeout(() => (e.target.textContent = 'Copy'), 1200); } }, 'Copy')); }
	return box;
}

/* ----- the log: turns fold into one summary chip, steps open to their detail (build's ensureGroup/addStep, without the live
   streaming parts, the file viewer and the activity panel) ----- */
const $log = $('log');
const newR = () => ({ target: null, group: null, steps: new Map(), cards: new Map(), thoughts: [], catching: true, lastCompact: null });
let R = newR();
let stuck = true;
const nearBottom = (px = 140) => $log.scrollHeight - $log.scrollTop - $log.clientHeight < px;
$log.addEventListener('scroll', () => { stuck = nearBottom(); $('jump').hidden = stuck; }, { passive: true });
$('jump').addEventListener('click', () => { stuck = true; $log.scrollTop = $log.scrollHeight; $('jump').hidden = true; });
function scrollDown() { if (stuck) $log.scrollTop = $log.scrollHeight; }
function append(node) {
	const into = R.target || $log, w = R.target ? null : $('working');
	if (w && w.parentNode === into) into.insertBefore(node, w); else into.append(node);
	if (!R.catching && !R.target) node.classList?.add('enter');
	return node;
}
function setOpen(g, open) { g.el.classList.toggle('open', open); g.stepsEl.hidden = !open; g.chip.setAttribute('aria-expanded', String(open)); }
function ensureGroup() {
	if (R.group) return R.group;
	const g = { steps: [], running: true, auto: !R.catching };
	g.sum = h('span', { class: 'gsum' });
	g.stepsEl = h('div', { class: 'steps', hidden: true });
	g.chip = h('button', { class: 'gchip', type: 'button', 'aria-expanded': 'false', onclick: () => { g.userToggled = true; setOpen(g, !g.el.classList.contains('open')); paintGroup(g); } }, h('span', { class: 'gi' }), g.sum, h('span', { class: 'chev' }, '›'));
	g.el = h('div', { class: 'group running' }, g.chip, g.stepsEl);
	append(g.el);
	if (g.auto) setOpen(g, true);
	return (R.group = g);
}
function paintGroup(g) {
	const last = g.steps[g.steps.length - 1];
	const real = g.steps.filter((s) => !s.thinking).length;
	g.sum.replaceChildren(...(g.running && last && !g.stepsEl.hidden ? [real ? `${real} step${real === 1 ? '' : 's'} so far` : 'Thinking'] : g.running && last ? labelNodes(last, last.result == null) : summarize(g.steps)));
	g.el.classList.toggle('running', g.running);
	g.el.classList.toggle('done', !g.running && !g.steps.some((s) => s.isError));
	g.el.classList.toggle('err', !g.running && g.steps.some((s) => s.isError));
}
function closeGroup() { const g = R.group; if (!g) return; g.running = false; paintGroup(g); if (g.auto && !g.userToggled) setOpen(g, false); R.group = null; }
function setDetail(step, open) { if (open) step.detail.replaceChildren(...detailFor(step)); step.detail.hidden = !open; step.head.setAttribute('aria-expanded', String(open)); }
function addStep(step) {
	const g = ensureGroup();
	step.d = step.thinking ? { cat: 'think' } : step.memory ? describeMemory(step.memory) : describe(step.name, step.input);
	step.label = h('span', { class: 'sl' }); step.state = h('span', { class: 'sstate' });
	step.detail = h('div', { class: 'detail', hidden: true });
	step.head = h('button', { class: 'shead', type: 'button', 'aria-expanded': 'false', onclick: () => { step.userToggled = true; setDetail(step, step.detail.hidden); } }, step.label, step.state, h('span', { class: 'chev' }, '›'));
	step.el = h('div', { class: 'step', 'data-k': step.id || '' }, step.head, step.detail);
	g.steps.push(step); g.stepsEl.append(step.el);
	if (!step.thinking) R.thoughts = [];
	if (step.id) R.steps.set(step.id, step);
	paintStep(step); paintGroup(g);
	return step;
}
function paintStep(step) {
	step.label.replaceChildren(...labelNodes(step, !step.thinking && step.result == null));
	if ((step.name === 'Edit' || step.name === 'Write') && step.input) step.state.textContent = step.name === 'Edit' ? diffStat(step.input.old_string || '', step.input.new_string || '') : `+${String(step.input.content || '').split('\n').length}`;
	step.el.classList.toggle('err', Boolean(step.isError));
}
function subDetail(p) { if (p.detail.hidden) return; p.detail.replaceChildren(...detailFor(p)); }
function finalText(text, ref) { R.thoughts = []; closeGroup(); const el = md(text); if (ref) el.dataset.ref = ref; append(el); } // ref: the reply's link target (deep links, below)
const timeOf = (at) => { try { return new Date(at).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' }); } catch { return ''; } };

// build's own message in the chat (a status update, a wake-up, a scheduled run): the compact folded row build draws (js/transcript.js
// sysRow, app.css .sysmsg), with its label and "not from <name>"; tap or click opens the full text. Chats are named, not linked.
const ST_CLASS = { finished: 'ok', 'waiting for you': 'attn', failed: 'bad' };
function sysRow(ev) {
	const inj = ev.inj, items = inj.items || [];
	const st = (it) => (it.state ? h('span', { class: 'smst ' + (ST_CLASS[it.state] || '') }, it.state) : null);
	const name = (it) => h('span', { class: 'smchat' }, h('span', null, it.title || 'A chat'));
	const line = items.length ? [name(items[0]), st(items[0]), items.length > 1 ? h('small', { class: 'smmore' }, `+${items.length - 1} more`) : null] : [h('span', { class: 'smsum' }, inj.summary)];
	const body = items.length ? items.map((it) => h('div', { class: 'smitem' }, name(it), st(it), it.text ? h('div', { class: 'smtxt' }, it.text) : null)) : [h('div', { class: 'smtxt' }, inj.body || inj.summary)];
	return h('div', { class: 'sysmsg k-' + inj.kind, title: ev.at ? timeOf(ev.at) : null, 'data-ref': ev.uuid || null }, h('details', null,
		h('summary', { class: 'smh' }, h('span', { class: 'smlab' }, h('b', null, inj.label), h('span', { class: 'smnf' }, '· ' + (ev.notFrom || 'not from the user'))), h('span', { class: 'smline' }, ...line)),
		h('div', { class: 'smbody' }, ...body)));
}
function render(ev) {
	switch (ev.t) {
		case 'user': {
			closeGroup(); R.thoughts = [];
			if (ev.inj) { append(sysRow(ev)); break; } // build's own message or another chat's, never his (lib/share.mjs injPublic; js/transcript.js sysRow in build)
			const bubble = ev.text ? h('div', { class: 'bubble' }, ev.text) : null;
			append(h('div', { class: 'user', title: ev.at ? timeOf(ev.at) : null, 'data-ref': ev.uuid || null },
				ev.images?.length ? h('div', { class: 'imgs' }, ev.images.map((src) => h('img', { src: BASE + src, alt: 'attached image', loading: 'lazy' }))) : null,
				ev.files?.length ? h('div', { class: 'files' }, ev.files.map((f) => h('span', { class: 'fchip' }, h('span', { class: 'fn' }, f.name)))) : null,
				ev.quick ? h('div', { class: 'qtline' }, h('span', { class: 'qtchip' }, 'Quick thought')) : null, // from the Quick thought box (lib/share.mjs qtPublic): his words only, no guess
				bubble, ev.midTurn ? h('div', { class: 'flag' }, 'sent while Claude was working') : null));
			break;
		}
		case 'assistant':
			if (ev.synthetic) { closeGroup(); for (const b of ev.blocks) if (b.type === 'text') append(h('div', { class: 'note bad' }, b.text)); break; }
			for (const b of ev.blocks) {
				if (ev.parent) {
					const p = R.steps.get(ev.parent); if (!p) continue;
					if (b.type === 'tool_use') { p.sub = (p.sub || 0) + 1; (p.subSteps ||= []).push({ id: b.id, d: describe(b.name, b.input) }); }
					else if (b.type === 'text' && b.text.trim()) (p.subSteps ||= []).push({ say: b.text });
					else continue;
					if (p.subSteps.length > 80) p.subSteps.shift();
					paintStep(p); if (R.group) paintGroup(R.group); subDetail(p);
					continue;
				}
				if (b.type === 'text') finalText(b.text, ev.uuid ? `${ev.uuid}.${ev.blocks.filter((x) => x.type === 'text').indexOf(b)}` : null);
				else if (b.type === 'thinking') { const s = addStep({ thinking: true, text: b.text || '', took: b.took, tokens: b.tokens, result: '' }); if ((b.text || '').trim()) { setDetail(s, true); R.thoughts.push(b.text); } else s.el.classList.add('plain'); }
				else if (b.type === 'tool_use' && !['AskUserQuestion', 'ExitPlanMode', 'ToolSearch'].includes(b.name)) addStep({ id: b.id, name: b.name, input: b.input, result: null });
			}
			break;
		case 'tool_result': {
			if (ev.parent) { const p = R.steps.get(ev.parent); const x = ev.isError && p?.subSteps?.find((y) => y.id === ev.id); if (x) { x.err = true; subDetail(p); } break; }
			const step = R.steps.get(ev.id); if (!step) break;
			step.result = ev.text || (ev.images ? `(${ev.images} image${ev.images === 1 ? '' : 's'})` : ''); step.isError = ev.isError;
			if (/running in background/i.test(step.result)) step.bg = true;
			if (/Async agent launched/i.test(step.result)) { step.launched = true; step.result = 'Running in the background. Claude is told when it finishes and will report back here.'; }
			if (ev.isError && /tapped Deny|request was cancelled|doesn't want to proceed/i.test(step.result)) step.blocked = true;
			paintStep(step); if (R.group) paintGroup(R.group);
			if (!step.detail.hidden) step.detail.replaceChildren(...detailFor(step));
			break;
		}
		case 'memory': addStep({ memory: ev.memories, result: '' }); break;
		case 'result':
			closeGroup();
			if (ev.isError && ev.text && !/· Please run \/login\s*$/.test(ev.text)) append(h('div', { class: 'note bad' }, trunc(ev.text, 400)));
			else if (ev.errors?.length) append(h('div', { class: 'note bad' }, trunc(ev.errors.join(' · '), 600)));
			break;
		case 'question': questionCard(ev); break;
		case 'plan': planCard(ev); break;
		case 'permission': permissionCard(ev); break;
		case 'resolved': R.cards.get(ev.reqId)?.(ev); break;
		case 'compact': {
			closeGroup();
			const kids = [...(R.target || $log).children].filter((k) => k.id !== 'working');
			let c = R.lastCompact && kids[kids.length - 1] === R.lastCompact.el ? R.lastCompact : null;
			if (!c) { c = { label: h('span', null), extra: h('span', null), sum: null }; c.el = h('div', { class: 'compaction' }, h('div', { class: 'divider' }, c.label, c.extra)); append(c.el); R.lastCompact = c; }
			if (ev.preTokens) c.tokens = ev.preTokens;
			c.label.textContent = `Conversation compacted${c.tokens ? ` (was ${Math.round(c.tokens / 1000)}k tokens)` : ''}`;
			if (ev.text && !c.sum) { c.sum = h('div', { class: 'think', hidden: true }, h('div', null, ev.text)); c.el.append(c.sum); c.extra.replaceChildren(' · ', h('button', { class: 'tapword', type: 'button', onclick: () => { c.sum.hidden = !c.sum.hidden; } }, 'read the summary')); }
			break;
		}
		case 'peer': closeGroup(); append(h('div', { class: 'peer' }, h('div', { class: 'flag' }, `From session ${ev.from}`), h('div', { class: 'bubble' }, ev.text))); break;
		case 'taskdone': {
			const body = ev.result ? h('div', { class: 'think', hidden: true }, h('div', null, ev.result)) : null;
			const word = ev.status === 'completed' ? '' : ev.status === 'failed' ? ' (failed)' : ` (${ev.status})`;
			append(h('div', { class: 'note' + (ev.status === 'failed' ? ' bad' : '') }, `In the background: ${ev.summary || `task ${ev.taskId || ''}`}${word}`, body ? [' · ', h('button', { class: 'tapword', type: 'button', onclick: () => { body.hidden = !body.hidden; } }, 'what it reported')] : null, body));
			break;
		}
		case 'note': { const ts = (Array.isArray(ev.times) ? ev.times : []).filter((x) => x?.s && x.ms > 0).sort((a, b) => b.s.length - a.s.length), loc = (x) => new Date(x.ms).toLocaleString(undefined, x.style === 'wday' ? { weekday: 'short', hour: 'numeric', minute: '2-digit' } : x.style === 'near' && new Date(x.ms).toDateString() === new Date().toDateString() ? { hour: 'numeric', minute: '2-digit' } : { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); append(h('div', { class: 'note' + (ev.bad ? ' bad' : '') }, ts.length ? String(ev.text ?? '').replace(new RegExp(ts.map((x) => x.s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g'), (m) => loc(ts.find((x) => x.s === m))) : ev.text)); break; } // reset times in the viewer's zone, one pass (lib/local-times.mjs)
		case 'error': closeGroup(); append(h('div', { class: 'note bad' }, ev.text)); break;
	}
}

/* ----- cards, read-only: what Claude asked and what was answered ----- */
function questionCard(ev) {
	closeGroup();
	const why = R.thoughts.length ? h('div', { class: 'qwhy' }, h('div', { class: 'qwl' }, 'What Claude was thinking'), h('div', { class: 'think' }, h('div', null, R.thoughts.join('\n\n').trim()))) : null;
	R.thoughts = [];
	const card = h('div', { class: 'card' }, why, (ev.questions || []).map((q) => [q.header ? h('div', { class: 'qhead' }, q.header) : null, h('div', { class: 'qq' }, q.question),
		h('div', { class: 'qopts' }, (q.options || []).map((o) => h('div', { class: 'qopt' }, h('b', null, o.label), o.description ? h('span', null, o.description) : null)))]),
		h('div', { class: 'why' }, 'Waiting for an answer from the chat’s owner.'));
	R.cards.set(ev.reqId, (res) => card.replaceWith(answeredQuestion(ev.questions || [], res)));
	append(card);
}
function answeredQuestion(questions, res) {
	const n = questions.length, ans = res.answers || {}, q0 = questions[0]?.question || '';
	const sum = res.cancelled ? (n > 1 ? `${n} questions, dismissed` : `Dismissed: ${q0}`) : n > 1 ? `Answered ${n} questions` : `${q0} → ${ans[q0] || 'no option picked'}`;
	const body = h('div', { class: 'steps qrecord' + (questions.length > 1 ? ' multi' : ''), hidden: true }, questions.map((q) => {
		const a = ans[q.question];
		const picked = new Set((q.options || []).map((o) => o.label).filter((l) => a != null && (a === l || a.split(', ').includes(l))));
		const typed = a && !picked.has(a) ? a.split(', ').filter((x) => !picked.has(x)).join(', ') : '';
		return h('div', { class: 'qr' }, q.header ? h('div', { class: 'qhead' }, q.header) : null, h('div', { class: 'qq' }, q.question),
			h('div', { class: 'qopts' }, (q.options || []).map((o) => h('div', { class: 'qopt' + (picked.has(o.label) ? ' on' : '') }, h('b', null, (picked.has(o.label) ? '✓ ' : '') + o.label), o.description ? h('span', null, o.description) : null))),
			typed ? h('div', { class: 'qtyped' }, h('div', { class: 'lbl' }, 'Answered'), h('div', null, typed)) : null,
			res.notes?.[q.question] ? h('div', { class: 'qanote' }, `Note: ${res.notes[q.question]}`) : null);
	}), res.note ? h('div', { class: 'qr' }, h('div', { class: 'lbl' }, 'Note'), h('div', { class: 'qanote c-inherit' }, res.note)) : null);
	const el = h('div', { class: 'group qdone' + (res.cancelled ? ' dismissed' : ' done') });
	const chip = h('button', { class: 'gchip', type: 'button', 'aria-expanded': 'false', onclick: () => { const open = body.hidden; body.hidden = !open; el.classList.toggle('open', open); chip.setAttribute('aria-expanded', String(open)); } }, h('span', { class: 'gi' }), h('span', { class: 'gsum' }, sum), h('span', { class: 'chev' }, '›'));
	el.append(chip, body);
	return el;
}
function planCard(ev) {
	const done = h('div', { class: 'why' }, 'Waiting for the chat’s owner to approve.');
	const card = h('div', { class: 'card plan' }, h('div', { class: 'ct' }, 'Claude’s plan'), ev.plan ? md(ev.plan) : h('div', { class: 'why' }, 'The plan is in Claude’s last message above.'), done);
	R.cards.set(ev.reqId, (res) => done.replaceWith(h('div', { class: 'done' }, res.cancelled ? 'No longer needed.' : res.decision === 'allow' ? 'The plan was approved.' : 'Claude was asked to keep planning.')));
	append(card);
}
function permissionCard(ev) {
	const i = ev.input || {}, d = describe(ev.tool, i), flang = hlLangOf(i.file_path);
	const change = ev.tool === 'Edit' ? diffEl(i.old_string || '', i.new_string || '', flang) : ev.tool === 'Write' ? diffEl('', i.content || '', flang) : hlPre(ev.tool === 'Bash' ? i.command || '' : JSON.stringify(i, null, 2), ev.tool === 'Bash' ? 'bash' : 'json', null);
	const done = h('div', { class: 'why' }, 'Waiting for the chat’s owner.');
	const card = h('div', { class: 'card' }, h('div', { class: 'ct' }, `Claude asks to ${String(d.run || ev.tool).toLowerCase()}`), change, done);
	R.cards.set(ev.reqId, (res) => done.replaceWith(h('div', { class: 'done' }, res.cancelled ? 'No longer needed.' : res.decision === 'deny' ? 'Declined.' : 'Allowed.')));
	append(card);
}

/* ----- the working line and the text Claude is writing ----- */
let state = 'idle', since = null, partial = null;
function paintWorking() {
	let w = $('working');
	const busy = state === 'running' || state === 'requires_action';
	if (!busy) { w?.remove(); return; }
	if (!w) { w = h('div', { class: 'working', id: 'working' }, h('span', { class: 'spark' }), h('span', { class: 'wl' }), h('span', { class: 'wt' })); $log.append(w); }
	const last = R.group?.steps[R.group.steps.length - 1];
	w.querySelector('.wl').replaceChildren(...(state === 'requires_action' ? ['Waiting for an answer'] : partial ? ['Writing'] : last && last.result == null ? labelNodes(last, true) : ['Working']));
	w.querySelector('.wt').textContent = since ? fmtDur(Date.now() - since) : '';
}
function paintPartial() {
	let p = $('partial');
	if (!partial || state !== 'running') { p?.remove(); return; }
	const fresh = md(partial, { live: true }); fresh.classList.add('live'); fresh.id = 'partial';
	if (p) p.replaceWith(fresh); else append(fresh);
}
function paintState() {
	if (ITEM) return;
	const box = $('sstate'), word = state === 'running' ? 'Working' : state === 'requires_action' ? 'Waiting for an answer' : 'Idle';
	box.className = 'sst ' + (state === 'running' ? 'running' : state === 'requires_action' ? 'waiting' : '');
	box.replaceChildren(h('span', { class: 'dot' }), word + (state === 'running' && since ? ` · ${fmtDur(Date.now() - since)}` : ''));
}
setInterval(() => { if (state === 'running' || state === 'requires_action') { paintWorking(); paintState(); } }, 1000);

/* ----- a link to ONE reply or ONE file (lib/share-items.mjs): the reply is drawn by render() like any reply; a file by share-file.js ----- */
let ITEM = null;
const fmtWhen = (t) => { try { return new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }); } catch { return ''; } };
function itemShown(it) {
	$('sstate').className = 'sst'; $('sstate').replaceChildren(it.kind === 'reply' ? 'Shared reply' : 'Shared file', it.expires ? ` \u00b7 until ${fmtWhen(it.expires)}` : '');
	$('sfoot').textContent = it.kind === 'reply' ? 'One reply from a Claude Code chat, shared read-only. Nothing else from the chat is here.' : 'One file, shared read-only as it was when the link was made.';
	if (it.kind === 'file') { window.shareFileLast = it; window.shareFile?.(it); }
}
window.shareMd = (t) => md(t); window.shareHl = (t, name) => hlPre(t, hlLangOf(name), null); // for share-file.js

/* ----- loading: the latest stretch first, earlier ones on request, then what is new every few seconds ----- */
const L = { epoch: null, seq: 0, older: 0, loadingOlder: false, olderShown: false };
function olderButton() {
	$log.querySelector('.older')?.remove();
	if (L.older) $log.prepend(h('button', { class: 'older', type: 'button', onclick: loadOlder }, 'Show earlier messages'));
}
async function loadOlder() {
	if (L.loadingOlder || !L.older) return; L.loadingOlder = true;
	try {
		const r = await get(`${BASE}/older?epoch=${encodeURIComponent(L.epoch)}&before=${L.older}`);
		if (!r) return;
		const keep = R; R = newR(); R.target = document.createElement('div');
		for (const ev of r.events) render(ev); closeGroup();
		const box = R.target; R = keep;
		const first = $log.querySelector('.older')?.nextSibling || $log.firstChild, y = $log.scrollHeight;
		while (box.firstChild) $log.insertBefore(box.firstChild, first);
		$log.scrollTop += $log.scrollHeight - y;
		L.older = r.older; L.olderShown = true; olderButton();
	} finally { L.loadingOlder = false; }
}
let gone = false;
async function get(url) {
	const r = await fetch(url, { cache: 'no-store', credentials: 'omit' });
	if (r.status === 404) { gone = true; return null; }
	if (!r.ok) throw new Error(String(r.status));
	return r.json();
}
async function poll() {
	const q = new URLSearchParams();
	if (L.epoch) { q.set('epoch', L.epoch); q.set('after', String(L.seq)); }
	if (SG.mine.size) q.set('mine', [...SG.mine.keys()].join(','));
	const r = await get(`${BASE}/data?${q}`);
	if (!r) return;
	const was = stuck || !L.epoch;
	ITEM = r.item || null; // a link to one reply or one file (lib/share-items.mjs): no live state, no suggestions, its own page title
	document.title = ITEM ? r.title : `${r.title} · shared chat`; $('stitle').textContent = r.title;
	let reopen = null, keepY = null;
	if (r.reset) {
		// a reset (the server re-read the transcript: a restart, a rewind, a terminal writing to it) keeps what was open and,
		// when the reader was not at the end and had not loaded earlier stretches, where he was
		reopen = new Set([...$log.querySelectorAll('.step[data-k]:not([data-k=""]) > .detail:not([hidden])')].map((d) => d.parentNode.dataset.k));
		if (L.epoch && !was && !L.olderShown) keepY = $log.scrollTop;
		L.olderShown = false;
		$log.replaceChildren(); R = newR(); L.older = r.older;
	}
	L.epoch = r.epoch; L.seq = r.seq;
	R.catching = Boolean(r.reset);
	$('partial')?.remove();
	for (const ev of r.events) render(ev);
	if (r.reset) {
		R.catching = false; olderButton();
		for (const k of reopen) { const s = R.steps.get(k); if (s && s.detail.hidden) { const g = s.el.closest('.group'); if (g?.querySelector('.steps')?.hidden) { g.classList.add('open'); g.querySelector('.steps').hidden = false; } setDetail(s, true); } }
	}
	state = r.state; since = r.since; partial = r.partial;
	if (state !== 'running' && state !== 'requires_action') closeGroup();
	paintPartial(); paintWorking(); paintState();
	if (ITEM && r.reset) itemShown(ITEM);
	if (was) { stuck = true; scrollDown(); } else if (keepY != null) $log.scrollTop = keepY;
	sgPaint(r.suggest, r.mine || {});
	if (DL.want && r.reset && !DL.busy) landSoon();
	window.shareDeskLast = desks = r.desks || null; window.shareDesk?.(desks); // the chat's desktops, view only (share-desk.js; a module, so it may load after the first poll and reads shareDeskLast)
}
/* ----- a link to one item (Ben, 2026-12-10: "deep linking to a specific transcript item both public and private links"): <link>#<ref>,
   ref = his message's uuid, a reply's <uuid>.<n>, or a step's tool use id. Only what this link shows can be found: earlier stretches of
   the chat are loaded until it turns up (or there are none left); a ref from anywhere else finds nothing and says so. ----- */
const DL = { want: '', busy: false };
const refOk = (s) => /^[0-9a-f-]{36}(?:[.:]\d{1,3})?$|^[A-Za-z][\w-]{5,100}$/i.test(s);
function wantFromHash() { let s = location.hash.slice(1); try { s = decodeURIComponent(s); } catch {} s = s.replace(':', '.'); DL.want = refOk(s) ? s : ''; }
function findRef(ref) {
	const esc = (s) => (window.CSS?.escape ? CSS.escape(s) : s), q = (sel) => $log.querySelector(sel), e = esc(ref);
	return q(`[data-ref="${e}"]`) || q(`.step[data-k="${e}"]`) || (/\.0$/.test(ref) ? q(`[data-ref^="${esc(ref.slice(0, -1))}"]`) : null); // <uuid>.0: the reply's first text block, however the page numbered it
}
async function landSoon() {
	const ref = DL.want; if (!ref) return; DL.busy = true;
	try {
		let el = findRef(ref);
		for (let n = 0; !el && L.older && n < 60; n++) { await loadOlder(); el = findRef(ref); }
		$log.querySelector('.dlmiss')?.remove();
		if (!el) { $log.prepend(h('div', { class: 'note dlmiss' }, 'That message is not part of what this link shows.')); return; }
		const g = el.closest('.group'); if (g && !g.classList.contains('open')) g.querySelector(':scope > .gchip')?.click();
		if (el.matches('.step')) { const d = el.querySelector(':scope > .detail'); if (d?.hidden) el.querySelector(':scope > .shead')?.click(); }
		stuck = false; $('jump').hidden = false;
		requestAnimationFrame(() => { el.scrollIntoView({ block: 'center' }); el.classList.remove('pinflash'); void el.offsetWidth; el.classList.add('pinflash'); setTimeout(() => el.classList.remove('pinflash'), 1800); });
	} finally { DL.busy = false; DL.want = ''; }
}
addEventListener('hashchange', () => { wantFromHash(); if (DL.want && L.epoch) landSoon(); });
wantFromHash();
function showGone() {
	desks = null; window.shareDesk?.(null);
	$log.replaceChildren(h('div', { class: 'welcome' }, ITEM ? 'This link no longer works.' : 'This chat is no longer shared.')); window.shareFileLast = null;
	$('sstate').replaceChildren(); $('stitle').textContent = 'Shared chat'; document.title = 'Shared chat'; sgPaint(false, {});
}
let desks = null;
async function loop() {
	let shownGone = false, fails = 0;
	for (;;) {
		gone = false;
		try { await poll(); fails = 0; } catch { fails++; }
		if (gone && !shownGone) { showGone(); shownGone = true; L.epoch = null; L.seq = 0; state = 'idle'; }
		else if (!gone && shownGone) shownGone = false;
		// a desktop shown but idle or paused: asked about every 4 s, so its picture comes back soon after it is in use again
		const wait = gone ? 30000 : ITEM ? 60000 : state === 'running' || state === 'requires_action' ? 2500 : desks?.some((d) => d.state !== 'live') ? 4000 : 8000;
		await new Promise((ok) => { const t = setTimeout(ok, Math.min(60_000, wait * (1 + fails))); window.sharePollNow = () => { clearTimeout(t); ok(); }; }); // share-desk.js asks at once when its picture drops
		while (document.hidden) await new Promise((ok) => document.addEventListener('visibilitychange', ok, { once: true }));
	}
}

/* ----- suggestions (only when the link allows them) ----- */
const SG = { mine: new Map(), on: false, name: '' }; // this tab's own suggestions: id -> { text, state }
const SG_WORD = { pending: 'Waiting for approval', sent: 'Sent to Claude', dismissed: 'Not sent' };
function sgPaint(on, states) {
	for (const [id, st] of Object.entries(states)) { if (st === 'gone') SG.mine.delete(id); else { const x = SG.mine.get(id); if (x) x.state = st; } } // gone: pruned after a week
	SG.on = Boolean(on);
	const box = $('suggest');
	box.hidden = !SG.on && !SG.mine.size;
	$('sform').hidden = !SG.on;
	$('smine').replaceChildren(...[...SG.mine.values()].reverse().map((x) => h('div', { class: 'smine ' + x.state }, h('span', { class: 'sgw' }, SG_WORD[x.state] || x.state), h('span', { class: 'sgt' }, trunc(x.text, 140)))));
}
// a plain button, not a form: the sandbox (no allow-forms) blocks form submission, so a submit event would never fire
async function sgSend() {
	const text = $('stext').value.trim(), name = $('sname').value.trim(), btn = $('ssend'), msg = $('smsg');
	if (!text) { $('stext').focus(); return; }
	btn.disabled = true; msg.textContent = 'Sending…';
	try {
		const r = await fetch(`${BASE}/suggest`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify({ name, text }), credentials: 'omit' });
		const b = await r.json().catch(() => ({}));
		if (!r.ok) throw new Error(b.error || (r.status === 404 ? 'Suggestions are off for this chat.' : `The server said ${r.status}.`));
		SG.mine.set(b.id, { text, state: b.state || 'pending' }); $('stext').value = ''; msg.textContent = 'Sent for approval. It shows here once the chat’s owner decides.';
		sgPaint(SG.on, {});
	} catch (err) { msg.textContent = err.message; }
	btn.disabled = false;
}
$('ssend').addEventListener('click', sgSend);
$('stext').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); sgSend(); } });
loop();
