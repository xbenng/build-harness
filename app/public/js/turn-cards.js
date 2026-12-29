// The turn's checklist and recap cards (the chat's TodoWrite / task tools, lib/turntools.mjs wrap_up): drawn from the tool calls themselves, so a reload
// shows what the live turn did. One checklist per turn, updated in place by later calls (an `advance` call's list comes from its
// result, the <plan> JSON). While the turn runs it is docked above the message box (#planbar, like a waiting question's #qbar), so it
// stays in sight however far the turn's steps and text run, as in the Claude desktop app; when the turn ends (its result), a new turn
// starts or another chat opens, it settles into the transcript where the turn's first checklist call came (a hidden placeholder). On a reload
// it goes straight there. The recap is a card of its own; wrap_up is called before the turn's closing text, so when the turn ends
// (its result, or a new turn) the card moves below that text, the last thing in the turn, on a reload too. Its reply buttons send their words as the user's next message. Nothing here runs at load.
// The checklist folds (Ben, 2026-12-19: "task list card should be collapsible"): its title is a button with the fold chevron the
// sidebar's folds use; folded, the card is one line, "3 of 7 done · now: <step>". One fold state per device (localStorage
// `turnplan-folded`), for every checklist: a tap on one folds or opens them all, the docked one and those in the transcript.
import { h, api, fail, goHash } from '/js/core.js';
import { foldChev } from '/js/fold-motion.js';

// the checklist (issue #99, Thomas 2026-12-22): Claude Code's own TodoWrite and task tools, which chats use by habit and Claude Code keeps
// reminding them of; mcp__build__update_plan was build's own until then and still draws in older chats
const PLAN_TOOLS = ['TodoWrite', 'TaskCreate', 'TaskUpdate', 'mcp__build__update_plan'];
export const TURN_CARD_TOOLS = [...PLAN_TOOLS, 'mcp__build__wrap_up', 'mcp__build__hand_off', 'mcp__build__suggest_task', 'mcp__build__dismiss_task'];
const todo = (t) => ({ content: String(t?.content || t?.activeForm || ''), status: MARK[t?.status] ? t.status : 'pending' });
const PLAN = /<plan>([\s\S]*?)<\/plan>/;
const UUID = /^[0-9a-f-]{36}$/i, TASK = /<sidetask>([0-9a-f]{8})<\/sidetask>/, HAND = /<handoff>([\s\S]*?)<\/handoff>/;
const MARK = { completed: '✓', in_progress: '▸', pending: '○' };
const FOLD_KEY = 'turnplan-folded';
const folded = () => { try { return localStorage.getItem(FOLD_KEY) === '1'; } catch { return false; } };
let seq = 0; // ids tying each checklist's title button to its list (aria-controls)
// fold or open one checklist card: the title button says which (aria-expanded), CSS shows the one-line summary or the list
function setFold(card, f) { card.classList.toggle('folded', f); card.querySelector('.tp-t')?.setAttribute('aria-expanded', String(!f)); }
// the one-line summary of a folded checklist
export function planSummary(p) {
	const items = p?.items || [], done = items.filter((x) => x.status === 'completed').length, now = items.find((x) => x.status === 'in_progress');
	if (!items.length) return p?.intro || 'Plan';
	return `${done} of ${items.length} done${now ? ` · now: ${now.content}` : done === items.length ? '' : p?.intro ? ` · ${p.intro}` : ''}`;
}

// the list after a call, as the server computes it (lib/turntools.mjs nextPlan), for the call's input before its result arrives
function merge(prev, { intro, items } = {}) {
	const p = { intro: prev?.intro || '', items: prev?.items || [] };
	if (typeof intro === 'string') p.intro = intro;
	if (Array.isArray(items)) p.items = items.map((x) => ({ content: String(x?.content || ''), status: MARK[x?.status] ? x.status : 'pending' }));
	return p;
}

// append(node): transcript.js's, which places a node at the end of the open chat's log; S: the page state; live(): true when the event
// being drawn is happening now (not a reload's replay); dock(): the #planbar element
export function initTurnCards({ append, S, live = () => true, dock = () => document.getElementById('planbar') }) {
	let plan = null; // this turn's checklist: { el, spot (its place in the log), docked, ids, p }
	// Claude Code's task tools keep one list for the whole chat (TaskCreate adds, TaskUpdate changes by number), so it is kept across
	// turns; each turn's card shows it as it is after that turn's calls. TodoWrite sends its whole list each time.
	const tasks = new Map(), creates = new Map(); let madeN = 0;
	const taskPlan = () => ({ intro: '', items: [...tasks.values()].slice(0, 60).map((x) => ({ ...x })) });
	const asks = new Map(); // a suggest_task call's id -> its card, until its result gives the suggestion's id
	const hands = new Map(); // a hand_off call's id -> its card, until its result says which chat it went to
	let last = null; // this turn's recap card, moved to the turn's end when it ends
	const settle = () => { // into its place in the transcript; the recap to the end of the turn
		if (last) { if (last.isConnected) append(last); last = null; }
		if (!plan?.docked) return;
		plan.spot.replaceWith(plan.el); plan.docked = false;
		const d = dock(); if (d) d.hidden = !d.children.length;
	};
	// the card's parts are made once and filled in by paint(), so a keyboard user's focus on the title survives every update
	const build = () => {
		const id = `tplist-${++seq}`, el = h('div', { class: 'card turnplan', role: 'status', 'aria-live': 'polite' });
		const nm = h('span', { class: 'tp-nm' }), n = h('small', { class: 'tp-n' }), sum = h('span', { class: 'tp-sum' }), list = h('ul', { class: 'todo', id });
		const btn = h('button', { type: 'button', class: 'tp-t', 'aria-controls': id, title: 'Fold or open the checklist', onclick: (e) => {
			e.preventDefault(); const f = !el.classList.contains('folded');
			try { localStorage.setItem(FOLD_KEY, f ? '1' : '0'); } catch { /* private mode: this page only */ }
			// keep the title under the finger: a card in the transcript changes the log's height above whatever is below it
			const log = el.closest('#log'), top = btn.getBoundingClientRect().top;
			for (const c of document.querySelectorAll('.card.turnplan')) setFold(c, f);
			const d = btn.getBoundingClientRect().top - top; if (log && d) log.scrollTop += d;
		} }, foldChev(), nm, sum, n);
		const old = h('div', { class: 'sub tp-old', hidden: true }, 'From before your last message'); // a message sent mid-turn, and the list has not changed since
		el.append(h('div', { class: 'ct' }, btn), old, list); setFold(el, folded());
		return { el, nm, n, sum, list, btn, old };
	};
	const paint = () => {
		const p = plan.p || { intro: '', items: [] }, done = p.items.filter((x) => x.status === 'completed').length, c = plan.parts;
		c.nm.textContent = p.intro || 'Plan'; c.n.textContent = p.items.length ? `${done} of ${p.items.length}` : '';
		c.sum.textContent = planSummary(p); c.btn.title = p.intro ? `${p.intro} (fold or open the checklist)` : 'Fold or open the checklist';
		c.list.replaceChildren(...p.items.map((x) => h('li', { class: x.status }, h('span', { class: 'tm', 'aria-hidden': 'true' }, MARK[x.status]), h('span', { class: 'sr' }, `${x.status.replace('_', ' ')}: `), x.content)));
	};
	const recap = ({ recap: text = '', ask = '', actions = [] } = {}) => {
		const btns = (Array.isArray(actions) ? actions : []).slice(0, 3).map((a) => String(a)).filter(Boolean);
		const card = h('div', { class: 'card recap' }, h('div', { class: 'ct' }, 'Recap'),
			...String(text).split(/\n{2,}/).map((para) => h('p', null, para)),
			ask ? h('p', { class: 'ask' }, String(ask)) : null,
			btns.length ? h('div', { class: 'row' }, btns.map((label) => h('button', { class: 'btn sm', type: 'button', onclick: async (e) => {
				const all = [...card.querySelectorAll('.row button')]; all.forEach((b) => { b.disabled = true; });
				try { await api('POST', `/api/sessions/${S.current}/messages`, { text: label }); e.target.classList.add('on'); } catch (err) { all.forEach((b) => { b.disabled = false; }); fail(err); }
			} }, label))) : null);
		return card;
	};
	// where the work went, with a button that opens it (the page offers; it never moves by itself)
	const handed = (el, ev) => {
		let to = null; try { to = ev.isError ? null : JSON.parse(HAND.exec(ev.text || '')?.[1] || 'null'); } catch { /* a cut result */ }
		if (!UUID.test(to?.id || '')) { el.replaceChildren(h('div', { class: 'ct' }, 'Not handed off'), h('p', null, String(ev.text || '').replace(/^Not handed off: /, ''))); return; }
		el.replaceChildren(h('div', { class: 'ct' }, 'Handed off'), h('p', null, 'This work carries on in ', h('b', null, to.title || 'a new chat'), '.'),
			h('div', { class: 'row' }, h('a', { class: 'btn sm go', href: `#/s/${to.id}` }, 'Open the new chat')));
	};
	return {
		// a tool_use block: true when it was one of these (drawn here, not as a step)
		use(b) {
			if (PLAN_TOOLS.includes(b.name)) {
				if (!plan) {
					const parts = build();
					plan = { el: parts.el, parts, spot: h('div', { class: 'planspot', hidden: true }), ids: new Set(), p: null, docked: false }; paint();
					append(plan.spot); const d = dock();
					if (live() && d) { d.replaceChildren(plan.el); d.hidden = false; plan.docked = true; } else plan.spot.replaceWith(plan.el);
				}
				plan.ids.add(b.id); plan.parts.old.hidden = true; // updated since his last message
				const i = b.input || {};
				if (b.name === 'mcp__build__update_plan') { if (Array.isArray(i.items) || typeof i.intro === 'string') plan.p = merge(plan.p, i); } // older chats' own tool
				else if (b.name === 'TodoWrite') { if (Array.isArray(i.todos)) plan.p = { intro: '', items: i.todos.slice(0, 60).map(todo) }; }
				else if (b.name === 'TaskCreate') { const key = `new:${b.id}`; tasks.set(key, todo({ content: i.subject || i.description, status: 'pending' })); creates.set(b.id, key); plan.p = taskPlan(); }
				else if (b.name === 'TaskUpdate') { const id = String(i.taskId ?? ''); const x = tasks.get(id); if (x) { if (i.status === 'deleted') tasks.delete(id); else { if (MARK[i.status]) x.status = i.status; if (i.subject) x.content = String(i.subject); } plan.p = taskPlan(); } }
				paint();
				return true;
			}
			if (b.name === 'mcp__build__wrap_up') { last = append(recap(b.input)); return true; }
			if (b.name === 'mcp__build__hand_off') { const el = h('div', { class: 'card handoff', role: 'status' }, h('div', { class: 'ct' }, 'Handing off…')); hands.set(b.id, el); append(el); return true; }
			if (b.name === 'mcp__build__suggest_task') { const el = taskCard(b.input); asks.set(b.id, el); append(el); return true; }
			if (b.name === 'mcp__build__dismiss_task') return true; // its card says so (the status' sideTasks)
			return false;
		},
		// a tool_result event: true when it answered a checklist call (its <plan> is what the list became) or a hand-off
		result(ev) {
			const ask = asks.get(ev.id); if (ask) { asks.delete(ev.id); const id = !ev.isError && TASK.exec(ev.text || '')?.[1]; if (id) { ask.dataset.task = id; paintTask(ask, S.status); } else ask.remove(); return true; } // refused: Claude hears why, there is nothing to tap
			const hand = hands.get(ev.id); if (hand) { hands.delete(ev.id); handed(hand, ev); return true; }
			const made = creates.get(ev.id);
			if (made) { // "Task #3 created": the number later TaskUpdate calls use (else they are counted, as lib/viz.mjs planFrom does)
				creates.delete(ev.id); const x = tasks.get(made); tasks.delete(made);
				if (!ev.isError && x) { madeN++; tasks.set(/#(\d+)/.exec(ev.text || '')?.[1] || String(madeN), x); }
				if (plan?.ids.has(ev.id)) { plan.p = taskPlan(); paint(); }
				return true;
			}
			if (!plan?.ids.has(ev.id)) return false;
			const m = !ev.isError && PLAN.exec(ev.text || '');
			if (m) { try { plan.p = JSON.parse(m[1]); paint(); } catch { /* an older or cut result: the input's list stays */ } }
			return true;
		},
		// a new message from the user starts a new turn: its checklist is a new card
		newTurn() { settle(); plan = null; },
		// a message typed into the running turn: the card stays, marked as set before it until the next update
		midTurn() { if (plan) plan.parts.old.hidden = false; },
		// the turn ended (its result): the checklist settles into the transcript
		settle,
		// another chat opens (the log is emptied): nothing of this one stays docked
		reset() { const d = dock(); if (d) { d.replaceChildren(); d.hidden = true; } plan = null; last = null; hands.clear(); asks.clear(); tasks.clear(); creates.clear(); madeN = 0; },
	};
}

/* A suggested side task (lib/sidetasks.mjs): the card comes from the suggest_task call, what became of it from the chat's status
   (st.sideTasks), so every page and a reload show the same. paintSideTasks(st) runs on each status (js/session.js). */
function taskCard({ title = '', why = '', prompt = '' } = {}) {
	const act = async (e, action) => {
		const card = e.target.closest('.sidetask'), btns = [...card.querySelectorAll('.row button')]; btns.forEach((b) => { b.disabled = true; });
		try { await api('POST', `/api/sessions/${card._chat}/sidetask`, { id: card.dataset.task, action }); } catch (err) { btns.forEach((b) => { b.disabled = false; }); fail(err); }
	};
	return h('div', { class: 'card sidetask' }, h('div', { class: 'ct' }, h('small', null, 'Suggested side task'), h('span', null, String(title))),
		...String(why).split(/\n{2,}/).map((p) => h('p', null, p)),
		h('details', null, h('summary', null, 'What the new chat is told'), h('div', { class: 'stp' }, String(prompt))),
		h('div', { class: 'row', hidden: true }, h('button', { class: 'btn sm go', type: 'button', onclick: (e) => act(e, 'start') }, 'Start'), h('button', { class: 'btn sm', type: 'button', onclick: (e) => act(e, 'dismiss') }, 'Dismiss')),
		h('p', { class: 'sts', role: 'status' }));
}
const TASK_WORDS = { starting: 'Starting…', dismissed: 'Dismissed', withdrawn: 'Withdrawn: it no longer applies' };
function paintTask(card, st) {
	if (!st) return; // the chat's status is not here yet: the next one paints it
	const t = (st.sideTasks || []).find((x) => x.id === card.dataset.task), state = t?.state || 'gone', sig = JSON.stringify(t || state);
	if (card._sig === sig) return; card._sig = sig; card._chat = st.id;
	const row = card.querySelector('.row'); row.hidden = state !== 'open'; for (const b of row.querySelectorAll('button')) b.disabled = false;
	card.classList.toggle('closed', !['open', 'starting'].includes(state));
	card.querySelector('.sts').replaceChildren(...(state === 'started' ? (UUID.test(t.chat || '') ? ['Started → ', h('a', { href: `#/s/${t.chat}` }, 'open its chat')] : [t.note || 'It is on the task board.'])
		: [state === 'open' ? t.note || '' : TASK_WORDS[state] || 'No longer open here']));
}
export function paintSideTasks(st, root = document) { for (const c of root.querySelectorAll('.card.sidetask[data-task]')) paintTask(c, st); }
// the chat header's link back to the chat whose work this one carries on (lib/handoff.mjs; st.handedFrom)
export function handChip(from) {
	if (!UUID.test(from?.id || '')) return null;
	return h('a', { class: 'tag handtag', href: `#/s/${from.id}`, title: `Continued from “${from.title || 'another chat'}”`, onclick: (e) => { e.preventDefault(); e.stopPropagation(); goHash(`#/s/${from.id}`); } }, `Continued from ${from.title || 'another chat'}`);
}
// the chat header's chip for a pull request linked to the chat (lib/pr-watch.mjs; st.pr): its number, state and checks, a link to it
const CHECKS = { passing: '✓ checks', failing: '✗ checks', running: '⋯ checks' };
export function prChip(pr) {
	if (!pr?.url) return null;
	const words = [`PR #${pr.number}`, pr.state || 'checking', CHECKS[pr.checks] || null].filter(Boolean).join(' · ');
	return h('a', { class: `tag prtag ${pr.state || ''} ${pr.checks || ''}`, href: pr.url, target: '_blank', rel: 'noopener noreferrer', title: `${pr.owner}/${pr.repo}#${pr.number}${pr.title ? `: ${pr.title}` : ''} (build watches it)` }, words);
}
