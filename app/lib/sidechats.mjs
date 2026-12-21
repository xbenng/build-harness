// Side chats (/btw with tools; Ben's task board, 2026-12-05: "Let a side chat use tools, with the same tool access a normal chat has
// and respecting the chat's permissions. Keep side chats saved so they can be recalled later from the file explorer sidebar, listed
// under the chat they came from. Add a button on a side chat to open it in a new chat"). The 12-04 /btw (lib/btw.mjs) asked the CLI's
// own side question, which answers from the context with NO tools and keeps nothing. A side chat is instead a fork of the chat
// (ChatManager.fork, kind 'side'): its own claude process and transcript, the chat's whole context, every tool a chat has, the chat's
// permission level and the danger list (it is an ordinary View/Live underneath). The running turn of the chat it came from is never
// touched: the fork reads the transcript as it is on disk and goes on in a process of its own.
// Store meta `sideOf: <parent id>` keeps it out of every list (ChatManager.list skips it, as a meeting host), so the sidebar, search,
// the board and list_chats never see it; `sideAt` is how many user messages the fork began with (the page shows only what comes after);
// `sideQ` the first question. open() starts a fresh chat whose first message is its questions and answers.
// Notes: docs/features/sidebar-and-keyboard.md, "/btw side chats".
import { stripReminders } from './reminders.mjs';

export const SIDE_MAX = 20_000; // characters in a side question (a message may be 200,000; a side question is meant to be short)
const OPEN_MAX = 60_000; // characters carried into the new chat by open()
const fail = (status, message) => Object.assign(new Error(message), { status });

// added to the side chat's own system prompt (meta.systemPrompt, after the chat's own)
export const SIDE_NOTE = 'This conversation is a side chat (/btw): a fork of the main chat, opened beside it to answer a side question while the main chat may still be working in the same folder. Answer the question directly and briefly. You have the same tools as the main chat; use them when the question needs them, but do not change files or carry on the main chat\'s task unless the question asks you to. Do not use AskUserQuestion here: ask in plain text instead.';
const withNote = (own) => [own, SIDE_NOTE].filter((x) => typeof x === 'string' && x.trim()).join('\n\n');

export class SideChats {
	constructor(mgr) { this.mgr = mgr; }
	isSide(id) { return Boolean(this.mgr.store.session(id)?.sideOf); }

	// a new side chat of `v` that starts on `question`: { id, sideAt }
	async start(v, { question }) {
		const mgr = this.mgr;
		question = String(question || '').trim();
		if (!question) throw fail(400, 'Type a question after /btw.');
		if (question.length > SIDE_MAX) throw fail(413, `A side question is at most ${SIDE_MAX.toLocaleString('en')} characters.`);
		if (mgr.store.session(v.id)?.sideOf) throw fail(400, 'This is a side chat already: ask it here.');
		if (v.moving || v.switching || mgr.store.session(v.id)?.pendingMove) throw fail(409, 'This chat is moving or switching logins. Ask again in a moment.');
		if (mgr.restartBlocks?.(v)) throw fail(409, 'build is about to restart for an update. Ask again in a minute.');
		const meta = mgr.store.session(v.id) || {};
		const title = question.replace(/\s+/g, ' ').slice(0, 80);
		const r = await mgr.fork(v, { kind: 'side', title, meta: {
			sideOf: v.id, sideQ: question.slice(0, 2000), sideAt: 0,
			mode: v.live?.mode || meta.mode, // the permission level the chat has NOW (a live switch is not in meta until the CLI confirms it)
			systemPrompt: withNote(meta.systemPrompt)
		} });
		const sv = await mgr.view(r.id);
		if (!sv) throw fail(500, 'The side chat could not be opened.');
		const sideAt = sv.events.filter((e) => e.t === 'user').length; // what the fork copied: the page starts after it
		mgr.store.upsertSession(r.id, { sideAt });
		await mgr.message(sv, { text: question });
		return { id: r.id, sideAt };
	}

	// the event log's seq where the side chat's own part starts (the user message number sideAt), or 0 when there is none yet
	startSeq(sv) {
		const at = this.mgr.store.session(sv.id)?.sideAt || 0;
		let n = 0;
		for (const e of sv.events) if (e.t === 'user') { if (n === at) return e.seq; n++; }
		return 0;
	}

	// what the card needs to show a side chat: GET /api/sessions/:side/side (its own events: GET …/events?side=1, routes/sessions.mjs)
	async info(sv) {
		const m = this.mgr.store.session(sv.id) || {};
		if (!m.sideOf) throw fail(404, 'That is not a side chat.');
		return { id: sv.id, parentId: m.sideOf, question: m.sideQ || '', at: m.createdAt || 0, state: sv.live ? sv.live.state() : 'asleep', mode: sv.live?.mode || m.mode || null };
	}

	// the side chats of a chat, newest first (the files pane's "Side chats" section). In memory: the store's sessions object, no disk.
	list(parentId) {
		const out = [];
		for (const [id, m] of Object.entries(this.mgr.store.data.sessions)) {
			if (m?.sideOf !== parentId) continue;
			const v = this.mgr.views.get(id);
			out.push({ id, question: m.sideQ || m.title || '', at: m.createdAt || 0, last: Math.max(m.lastResultAt || 0, m.lastUserAt || 0, m.createdAt || 0), state: v?.live ? v.live.state() : 'asleep', preview: stripReminders(m.preview || '').slice(0, 200) });
		}
		return out.sort((a, b) => b.last - a.last).slice(0, 100);
	}

	// the side chat's own questions and answers, from its event log (after the copied part): [{ q, a }] with an answer only
	pairs(sv) {
		const from = this.startSeq(sv), out = [];
		if (!from) return out;
		for (const e of sv.events) {
			if (e.seq < from) continue;
			if (e.t === 'user' && !e.hidden) out.push({ q: stripReminders(e.text || ''), a: [] });
			else if (e.t === 'assistant' && !e.parent && out.length) for (const b of e.blocks || []) if (b.type === 'text' && b.text?.trim()) out[out.length - 1].a.push(b.text.trim());
		}
		return out.filter((p) => p.q && p.a.length).map((p) => ({ q: p.q, a: p.a.join('\n\n') }));
	}

	// "Open in new chat" (Ben's pick on the 2026-12-05 card: "Fresh chat with Q&A"): a new chat in the same folder and login, with the side
	// chat's model, effort and permission level, whose first message is the side questions and answers as text. The side chat stays where it is.
	async open(sv) {
		const mgr = this.mgr, m = mgr.store.session(sv.id) || {};
		if (!m.sideOf) throw fail(404, 'That is not a side chat.');
		const list = this.pairs(sv);
		if (!list.length) throw fail(409, 'The side chat has no answer yet to carry over.');
		const parent = mgr.store.session(m.sideOf) || {};
		let text = list.map((x) => `Side question: ${x.q}\nSide answer: ${x.a}`).join('\n\n');
		if (text.length > OPEN_MAX) text = text.slice(0, OPEN_MAX) + '\n[cut: the side answers were longer]';
		text = `Carried over from a side chat (/btw) of the chat "${(parent.title || 'untitled').slice(0, 120)}":\n\n${text}`;
		const nv = await mgr.create({ cwd: sv.cwd, account: sv.account, ...(sv.machine ? { machine: sv.machine } : {}), meta: { ...(m.model ? { model: m.model } : {}), ...(m.effort ? { effort: m.effort } : {}), ...(m.mode ? { mode: m.mode } : {}), sideFrom: sv.id, title: (m.sideQ || m.title || 'Side chat').replace(/\s+/g, ' ').slice(0, 80), lastUserAt: Date.now() } });
		await mgr.message(nv, { text });
		return { id: nv.id };
	}
}
