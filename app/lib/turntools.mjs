// A chat's own turn tools on build's in-process MCP server (lib/script.mjs scriptServer), next to the wake and question tools:
//   wrap_up       the turn's recap as a card of its own, apart from the working text, with an optional question and reply buttons
//   hand_off      a new chat that carries on this one's work from a written summary (lib/handoff.mjs)
//   suggest_task  a separate piece of work Claude noticed, as a card with Start and Dismiss (lib/sidetasks.mjs); dismiss_task withdraws it
//   watch_pr      link a GitHub pull request to this chat: a chip on the chat, and a push and a note (a new turn when idle) when its state or checks
//                 change, until it is merged or closed (lib/pr-watch.mjs)
// Borrowed from the Claude desktop app's wrap_up / PR linking (Thomas, 2026-12-19). Its update_plan checklist was here too until issue
// #99 (Thomas 2026-12-22): the card now comes from Claude Code's own TodoWrite / task tools, which chats use by habit (js/turn-cards.js). Always allowed (TURN_TOOLS): they
// only touch this chat (hand_off starts one with the same permission mode). The page draws wrap_up from the tool call itself, so a reload shows the same cards.
import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { handOff, handResult } from './handoff.mjs';
import { suggest, close } from './sidetasks.mjs';

export const TURN_TOOLS = ['mcp__build__wrap_up', 'mcp__build__watch_pr', 'mcp__build__hand_off', 'mcp__build__suggest_task', 'mcp__build__dismiss_task'];
const text = (s, isError = false) => ({ ...(isError ? { isError: true } : {}), content: [{ type: 'text', text: s }] });
export function turnTools(live) {
	const v = live.view;
	return [
		tool('wrap_up', `End a turn that did real work with a recap card shown apart from the working text: what was done and where things stand, in two to four plain sentences (the reply's own text can then stay short). Optional: ask, one question for the user; actions, up to three short replies they can tap, each sent as their next message. Call it last, then end your turn.`, {
			recap: z.string().describe('What was done and the state now, two to four plain sentences'),
			ask: z.string().optional().describe('One question for the user, if you need an answer to go on'),
			actions: z.array(z.string()).optional().describe('Up to three short replies the user can tap (each is sent as their message)')
		}, async ({ recap, actions }) => {
			if (!String(recap || '').trim()) return text('recap is empty.', true);
			const n = Array.isArray(actions) ? Math.min(actions.length, 3) : 0;
			return text(`Shown as this turn's recap${n ? ` with ${n} reply button${n === 1 ? '' : 's'}` : ''}. End your turn now.`);
		}, { alwaysLoad: true }),
		tool('hand_off', `Hand this chat's work to a NEW chat that starts clean and carries on from your summary; this chat gets a card linking to it. Use it when the user asks to hand off, when the work should move to another machine or project, or when this chat is so long that a fresh start with a good summary beats compaction. Never for a separate side task. The new chat knows ONLY the summary, so write it for someone who has seen nothing. It works in this chat's folder, machine and account unless you say otherwise; uncommitted files do not travel to another machine, so commit and push first. After it returns, end your turn: the new chat owns the work.`, {
			summary: z.string().describe('The whole handoff: the goal, what is done, what is left, key files, branches and commands, decisions and constraints (what the user said they want or do not want), open questions'),
			title: z.string().optional().describe("The new chat's title (default: this chat's)"),
			project: z.string().optional().describe("Another project, as in the picker (default: this chat's folder)"),
			machine: z.string().optional().describe('Another computer by name, or "local" for the one build runs on (default: this chat\'s); without project, the project of the same name there'),
			account: z.string().optional().describe("Another profile (default: this chat's)"),
			model: z.string().optional().describe('A model for the new chat, or "default" (default: the one picked for this chat)')
		}, async (a) => { try { return text(handResult(await handOff(live, a))); } catch (e) { return text(`Not handed off: ${e.message || e}`, true); } }, { alwaysLoad: true }),
		tool('suggest_task', `Suggest separate work you noticed but should NOT do inside the current task (a bug in another repo, a stray file, a gap in the checks). The user gets a card with your reason and two buttons, Start and Dismiss; nothing runs until they tap Start, which gives it a chat of its own. Returns at once: carry on with your current task, and do not wait for or ask about the answer. Only for genuinely separate work, at most a few per turn, never for part of the task at hand or a question to the user.`, {
			title: z.string().describe('What to do, in a few words'),
			why: z.string().describe('One short paragraph for the user: what you noticed and why it is worth doing'),
			prompt: z.string().describe('The complete first message for the new chat, which knows nothing of this one: the repo and paths, what is wrong, what to change, how to check it (under 3600 characters)'),
			project: z.string().optional().describe('The project it belongs to, as in the picker, when it is not obvious from the prompt'),
			machine: z.string().optional().describe('The computer it must run on, by name, only when it matters'),
			account: z.string().optional().describe('The profile it must run under, only when it matters')
		}, async (a) => { try { const t = suggest(live.mgr, v, a); return text(`<sidetask>${t.id}</sidetask>\nSuggested "${t.title}" (id ${t.id}). Carry on with your current task.`); } catch (e) { return text(String(e.message || e), true); } }, { alwaysLoad: true }),
		tool('dismiss_task', 'Withdraw a side task you suggested with suggest_task that no longer applies (you found it already fixed, or it turned out to be part of this task). Only one the user has not started or dismissed.', {
			id: z.string().describe('The id suggest_task returned')
		}, async ({ id }) => { try { return text(`Withdrew "${close(live.mgr, v, String(id || ''), 'withdrawn').title}".`); } catch (e) { return text(String(e.message || e), true); } }, { alwaysLoad: true }),
		tool('watch_pr', `Link a GitHub pull request to this chat and watch it: the chat shows a chip with its state and checks, and when it is merged or closed or its checks pass or fail, build sends the user a push and tells this chat: into the running turn, or as a new turn when the chat is idle, so you can end your turn and act when CI finishes (deploy on green, fix on red). One pull request per chat; stop: true unlinks it.`, {
			url: z.string().optional().describe('The pull request URL, e.g. https://github.com/owner/repo/pull/12'),
			stop: z.boolean().optional().describe('Stop watching and remove the chip')
		}, async ({ url, stop }) => {
			const pw = live.mgr.prWatch;
			if (!pw) return text('Watching pull requests is not available on this server.', true);
			try { return text(stop ? await pw.unwatch(v.id) : await pw.watch(v.id, String(url || ''))); } catch (e) { return text(String(e.message || e), true); }
		}, { alwaysLoad: true }),
	];
}
