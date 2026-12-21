// Wake-hook tools for a chat's own Claude (lib/wakes.mjs), on build's in-process MCP server next to run_script and the question
// tools: wake_me, cancel_wake, list_wakes. Always allowed (WAKE_TOOLS in allowedTools): they only touch this chat's own hooks.
// A subagent's call goes through the same server, so it sets the hook on the parent chat.
import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { USER_NAME } from './site.mjs';

export const WAKE_TOOLS = ['mcp__build__wake_me', 'mcp__build__cancel_wake', 'mcp__build__list_wakes', 'mcp__build__notify'];
// Claude Code's own PushNotification is off in build chats (2026-12-14): it counts any input in the last 60 s (every message, a
// wake-up's too) as "the user is at this terminal" and sends nothing, and past that it can only reach the Claude app through Remote
// Control, which build does not use. So it never reached Ben's phone. mcp__build__notify (below) goes through build's own push.
export const BUILD_DISALLOWED = ['PushNotification'];
const text = (s, isError = false) => ({ ...(isError ? { isError: true } : {}), content: [{ type: 'text', text: s }] });
const when = (ms) => new Date(ms).toLocaleString('sv').slice(0, 16);

export function wakeTools(live) {
	const v = live.view;
	const wakes = () => live.mgr.wakes;
	return [
		tool('wake_me', `Have build wake this chat later, then END YOUR TURN. When the first trigger is met (or the deadline passes) build posts your message into this chat as a new turn, even after build restarted. Use it instead of a background loop: after scheduling a deploy (after_restart: true, commit: the commit you installed), while waiting for a long systemd unit or job (unit), for a file to appear, vanish or change (path), or to come back at a time (in_s / at). Give any combination of triggers; the first one met wakes you. Without a deadline_s it wakes you after 24 h anyway (or 1 h after a later time trigger; at most 7 days); a deadline_s earlier than the time trigger is refused. Do NOT keep a background command running just to stay awake: it keeps the chat busy and every queued deploy waits for it.`, {
			message: z.string().describe('What to tell yourself when woken: what you were waiting for and what to do next (at most 4000 characters)'),
			in_s: z.number().optional().describe('Wake after this many seconds (10 s to 7 days)'),
			at: z.union([z.string(), z.number()]).optional().describe('Wake at this time: ISO time or epoch milliseconds, within 7 days'),
			after_restart: z.boolean().optional().describe('Wake once after the next time build starts (a deploy restart). The wake-up says which commit is live.'),
			commit: z.string().optional().describe('With after_restart: the commit you expect to be live (7+ hex characters); the wake-up says whether it is'),
			unit: z.string().optional().describe('A systemd user unit (systemctl --user): wake when it has ended: once seen live and then inactive, or after a grace period if never seen.'),
			path: z.string().optional().describe('An absolute path or ~/…: wake when it appears (default), is gone (exists: false) or changes (changed: true)'),
			exists: z.boolean().optional().describe('With path: false = wake when it is gone'),
			changed: z.boolean().optional().describe('With path: true = wake when its size or modified time differs from now'),
			deadline_s: z.number().optional().describe('Wake anyway after this many seconds (default 86400, at most 604800)')
		}, async (a) => {
			if (!wakes()) return text('Wake-ups are not available on this server.', true);
			try {
				const r = await wakes().create(v.id, a, { by: 'tool' });
				return text(`Wake-up ${r.id} set: ${r.label} (deadline ${when(r.deadline)}). End your turn now: build posts your message into this chat when it fires, and that survives restarts. Do not keep a background loop running just to stay awake: it keeps the chat busy and holds every deploy.`);
			} catch (e) { return text(String(e.message || e), true); }
		}, { alwaysLoad: true }),
		tool('cancel_wake', 'Cancel a wake-up of this chat that has not fired (by id), or all of them (all: true).', {
			id: z.string().optional().describe('The id wake_me returned'), all: z.boolean().optional().describe('Cancel every waiting wake-up of this chat')
		}, async ({ id, all }) => {
			if (!wakes()) return text('Wake-ups are not available on this server.', true);
			try {
				if (all) { const n = wakes().cancelAll(v.id); return text(n.length ? `Cancelled ${n.length} wake-up(s): ${n.map((w) => w.id).join(', ')}.` : 'No wake-ups were waiting.'); }
				if (!id) return text('Give an id, or all: true.', true);
				wakes().cancel(v.id, String(id)); return text(`Wake-up ${id} cancelled.`);
			} catch (e) { return text(String(e.message || e), true); }
		}, { alwaysLoad: true }),
		tool('notify', `Send ${USER_NAME} a notification NOW through build: their iPhone app (Apple push), the browsers they signed up (Web Push), or a toast on an open page if no device is reached. Use it when they asked for one (a test, "tell me when X finishes") or when something needs them and they may be away. It always goes out: build's own rules for automatic notifications (nothing while they are using a page, quiet hours, caps) do not apply to it, so do not use it for routine progress. Tapping it opens this chat. Keep the message under 200 characters. The result says which devices it reached.`, {
			message: z.string().min(1).max(600).describe('What to tell them, under 200 characters'),
			title: z.string().max(120).optional().describe('Optional title; default "<project>: <this chat\'s name>"')
		}, async ({ message, title }) => {
			if (!live.mgr.notifyNow) return text('Notifications are not available on this server.', true);
			try {
				const r = await live.mgr.notifyNow(v.id, { title: title || '', body: message, why: 'asked' });
				if (r.limited) return text('Not sent: this chat already sent 5 notifications in the last minute. Wait, or put it all in one.', true);
				const lines = (r.results || []).map((x) => `${x.device || 'a device'}${x.env ? ` (${x.env})` : ''}: ${x.ok ? 'reached' : x.skipped ? `skipped (${x.skipped})` : `not reached (${[x.status, x.reason].filter(Boolean).join(' ') || 'no reason given'}${x.removed ? '; its registration was dead and is removed' : ''})`}`);
				const head = r.sent ? `Sent: ${r.sent} device${r.sent === 1 ? '' : 's'} reached.` : 'No device was reached.';
				return text([head, ...lines, r.error ? `Error: ${r.error}` : '', r.toast ? 'No device took it, so it was shown as a toast on open pages.' : '', !r.sent && !(r.results || []).length ? `No device is signed up: ${USER_NAME} can turn notifications on in Settings > Notifications (in the iPhone app: Turn on for this iPhone).` : ''].filter(Boolean).join('\n'), !r.sent);
			} catch (e) { return text(`Could not send: ${e.message}`, true); }
		}, { alwaysLoad: true }),
		tool('list_wakes', 'List this chat\'s wake-ups that are waiting (id, what it waits for, deadline).', {}, async () => {
			if (!wakes()) return text('Wake-ups are not available on this server.', true);
			const ws = wakes().waiting(v.id);
			return text(ws.length ? ws.map((w) => `${w.id}: ${wakes().label(w)} (deadline ${when(w.deadline)}) - ${w.message.slice(0, 120).replace(/\n/g, ' ')}`).join('\n') : 'No wake-ups are waiting for this chat.');
		}, { alwaysLoad: true })
	];
}
