// The turn's checklist and recap cards (lib/turntools.mjs update_plan / wrap_up): drawn from the tool calls themselves, so a reload
// shows what the live turn did. One checklist per turn, updated in place by later calls (an `advance` call's list comes from its
// result, the <plan> JSON). While the turn runs it is docked above the message box (#planbar, like a waiting question's #qbar), so it
// stays in sight however far the turn's steps and text run, as in the Claude desktop app; when the turn ends (its result), a new turn
// starts or another chat opens, it settles into the transcript where the first update_plan came (a hidden placeholder). On a reload
// it goes straight there. The recap is a card of its own; wrap_up is called before the turn's closing text, so when the turn ends
// (its result, or a new turn) the card moves below that text, the last thing in the turn, on a reload too. Its reply buttons send their words as the user's next message. Nothing here runs at load.
import { h, api, fail } from '/js/core.js';

export const TURN_CARD_TOOLS = ['mcp__build__update_plan', 'mcp__build__wrap_up'];
const PLAN = /<plan>([\s\S]*?)<\/plan>/;
const MARK = { completed: '✓', in_progress: '▸', pending: '○' };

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
	let last = null; // this turn's recap card, moved to the turn's end when it ends
	const settle = () => { // into its place in the transcript; the recap to the end of the turn
		if (last) { if (last.isConnected) append(last); last = null; }
		if (!plan?.docked) return;
		plan.spot.replaceWith(plan.el); plan.docked = false;
		const d = dock(); if (d) d.hidden = !d.children.length;
	};
	const paint = () => {
		const p = plan.p || { intro: '', items: [] }, done = p.items.filter((x) => x.status === 'completed').length;
		plan.el.replaceChildren(
			h('div', { class: 'ct' }, h('span', null, p.intro || 'Plan'), p.items.length ? h('small', null, `${done} of ${p.items.length}`) : null),
			h('ul', { class: 'todo' }, p.items.map((x) => h('li', { class: x.status }, h('span', { class: 'tm', 'aria-hidden': 'true' }, MARK[x.status]), h('span', { class: 'sr' }, `${x.status.replace('_', ' ')}: `), x.content))));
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
	return {
		// a tool_use block: true when it was one of these (drawn here, not as a step)
		use(b) {
			if (b.name === 'mcp__build__update_plan') {
				if (!plan) {
					plan = { el: h('div', { class: 'card turnplan', role: 'status', 'aria-live': 'polite' }), spot: h('div', { class: 'planspot', hidden: true }), ids: new Set(), p: null, docked: false };
					append(plan.spot); const d = dock();
					if (live() && d) { d.replaceChildren(plan.el); d.hidden = false; plan.docked = true; } else plan.spot.replaceWith(plan.el);
				}
				plan.ids.add(b.id);
				if (Array.isArray(b.input?.items) || typeof b.input?.intro === 'string') { plan.p = merge(plan.p, b.input); paint(); }
				return true;
			}
			if (b.name === 'mcp__build__wrap_up') { last = append(recap(b.input)); return true; }
			return false;
		},
		// a tool_result event: true when it answered a checklist call (its <plan> is what the list became)
		result(ev) {
			if (!plan?.ids.has(ev.id)) return false;
			const m = !ev.isError && PLAN.exec(ev.text || '');
			if (m) { try { plan.p = JSON.parse(m[1]); paint(); } catch { /* an older or cut result: the input's list stays */ } }
			return true;
		},
		// a new message from the user starts a new turn: its checklist is a new card
		newTurn() { settle(); plan = null; },
		// the turn ended (its result): the checklist settles into the transcript
		settle,
		// another chat opens (the log is emptied): nothing of this one stays docked
		reset() { const d = dock(); if (d) { d.replaceChildren(); d.hidden = true; } plan = null; last = null; },
	};
}

// the chat header's chip for a pull request linked to the chat (lib/pr-watch.mjs; st.pr): its number, state and checks, a link to it
const CHECKS = { passing: '✓ checks', failing: '✗ checks', running: '⋯ checks' };
export function prChip(pr) {
	if (!pr?.url) return null;
	const words = [`PR #${pr.number}`, pr.state || 'checking', CHECKS[pr.checks] || null].filter(Boolean).join(' · ');
	return h('a', { class: `tag prtag ${pr.state || ''} ${pr.checks || ''}`, href: pr.url, target: '_blank', rel: 'noopener noreferrer', title: `${pr.owner}/${pr.repo}#${pr.number}${pr.title ? `: ${pr.title}` : ''} (build watches it)` }, words);
}
