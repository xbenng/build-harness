// Suggested side tasks (lib/turntools.mjs suggest_task / dismiss_task): Claude notices a separate problem it should not fix inside the
// task at hand and suggests it; the chat shows a card with Start and Dismiss (js/turn-cards.js). Nothing runs until the user taps Start
// (POST /api/sessions/:id/sidetask, never on the control socket: a chat cannot start its own suggestion). Start goes through the task
// board's dispatcher (Board.submit), as buildctl send to "auto" does, so it is a tracked card and its own chat. Borrowed from the Claude
// desktop app's spawn_task / dismiss_task (Thomas, 2026-12-19). Kept in the chat's store entry (meta.sideTasks), so they outlive a restart:
//   { id, title, why, prompt, project?, machine?, account?, at, state: 'open' | 'started' | 'dismissed' | 'withdrawn', chat?, card?, note? }
import { randomUUID } from 'node:crypto';
import { askedMachine } from './board-machines.mjs';

export const OPEN_MAX = 8, KEEP = 40, PROMPT_MAX = 3600; // the board keeps 4000 characters of a thought: title, prompt and hint fit
const err = (status, m) => Object.assign(new Error(m), { status });
const line = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const all = (mgr, id) => { const l = mgr.store.session(id)?.sideTasks; return Array.isArray(l) ? l : []; };
const busy = new Set(); // "<chat> <task>" being dispatched now: a second tap does not start it twice

// what the page gets with the chat's status: no prompt (the card has it from the tool call)
export function sideTasksOf(mgr, id) {
	return all(mgr, id).map((t) => ({ id: t.id, title: t.title, state: busy.has(`${id} ${t.id}`) ? 'starting' : t.state, ...(t.chat || t.card ? { chat: t.chat || mgr.board?.data?.cards.find((c) => c.id === t.card)?.session || null } : {}), ...(t.note ? { note: t.note } : {}) }));
}
function patch(mgr, v, tid, p) {
	mgr.store.upsertSession(v.id, { sideTasks: all(mgr, v.id).map((t) => (t.id === tid ? { ...t, ...p } : t)) }); v.pushStatus();
}

export function suggest(mgr, v, { title, why, prompt, project, machine, account } = {}) {
	const t = { id: randomUUID().slice(0, 8), title: line(title, 80), why: String(why || '').trim().slice(0, 1200), prompt: String(prompt || '').trim() };
	if (!t.title || !t.why || !t.prompt) throw err(400, 'title, why and prompt are all needed.');
	if (t.prompt.length > PROMPT_MAX) throw err(400, `prompt is ${t.prompt.length} characters; keep it under ${PROMPT_MAX} (name files to read instead of pasting them).`);
	if (machine) askedMachine(mgr, machine); // an unknown machine: said now, not when the user taps Start
	const had = all(mgr, v.id);
	if (had.filter((x) => x.state === 'open').length >= OPEN_MAX) throw err(409, `${OPEN_MAX} suggestions are waiting in this chat already; withdraw one with dismiss_task first.`);
	for (const [k, x] of Object.entries({ project, machine, account })) if (x) t[k] = line(x, 80);
	Object.assign(t, { at: Date.now(), state: 'open' });
	const closed = had.filter((x) => x.state !== 'open'), drop = new Set(closed.slice(0, Math.max(0, had.length + 1 - KEEP)).map((x) => x.id)); // the oldest closed ones go
	mgr.store.upsertSession(v.id, { sideTasks: [...had.filter((x) => !drop.has(x.id)), t] }); v.pushStatus();
	return t;
}
const open = (mgr, v, tid) => {
	const t = all(mgr, v.id).find((x) => x.id === tid);
	if (!t) throw err(404, 'no such suggestion in this chat');
	if (t.state !== 'open' || busy.has(`${v.id} ${tid}`)) throw err(409, t.state === 'open' ? 'it is being started' : `it was already ${t.state}`);
	return t;
};
export function close(mgr, v, tid, state) { const t = open(mgr, v, tid); patch(mgr, v, tid, { state, note: null }); return t; }

const ON_BOARD = { needs_ok: 'On the task board, waiting for your go-ahead.', needs_answer: 'On the task board, with a question for you.', waiting: 'On the task board, waiting for a free chat slot.', concierge: 'Handed to the Concierge.' };
// the user's tap: through the board's dispatcher, with the project, machine and account as hints
export async function start(mgr, v, tid) {
	const t = open(mgr, v, tid), key = `${v.id} ${tid}`;
	if (!mgr.board) throw err(503, 'the task board is not available on this server');
	busy.add(key); v.pushStatus();
	let p = {};
	try {
		const r = await mgr.board.submit({ text: `${t.title}\n\n${t.prompt}`, hint: t.project, machine: t.machine, account: t.account, from: mgr.store.session(v.id)?.concierge ? 'concierge' : v.id });
		if (r.outcome === 'failed') throw err(502, r.note || 'the board could not start it');
		p = { state: 'started', card: r.card, chat: r.chat || null, note: r.outcome === 'started' ? null : ON_BOARD[r.outcome] || 'It is on the task board.' };
	} catch (e) { p = { note: `Could not start it: ${line(e.message, 200)}` }; throw e; } finally { busy.delete(key); patch(mgr, v, tid, p); }
	return sideTasksOf(mgr, v.id).find((x) => x.id === tid);
}
// what the user did with it, for Claude: into the running turn, else with the next message
export const told = (t, how) => `[From build, about this chat's suggested side tasks] The user ${how === 'start' ? `started "${t.title}"; it runs in its own chat, so leave it alone here` : `dismissed "${t.title}"; do not suggest it again`}.`;
