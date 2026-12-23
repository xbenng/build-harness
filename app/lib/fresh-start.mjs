// A chat whose transcript the process cannot find (Windows host mode, 2026-12-15; David's Concierge): Claude Code answers a resume with
// "No conversation found with session ID: <id>" and exits 1. The chat used to stay stuck, every message failing the same way. Now the
// chat's process restarts ONCE as a new session under the same id (`--session-id`, the path every new chat takes), the message that was
// waiting is sent again, and the chat says earlier history could not be found. No loop: the restart is not a resume, so this cannot
// fire for it. The build chat id, its meta (title, pin, Concierge flag) and its place in the sidebar do not change.
import { randomUUID } from 'node:crypto';
import { UNSENT } from './restart-hold.mjs';
import { winRunner } from './config.mjs';
import { runnerOn } from './runner.mjs';
export const NO_CONVERSATION = /No conversation found with session ID/i;
export const noConversation = (x) => NO_CONVERSATION.test(typeof x === 'string' ? x : String(x?.message ?? x?.result ?? ''));
export const FRESH_NOTE = 'Earlier history for this chat could not be found on this side, so this is a fresh start. Your message was sent again.';

// Is this failure one we answer by starting fresh? Only with the Windows runner on (anywhere else a failed resume stays the error it
// always was), for the chat's current process (v.live === live), a resumed one that has not started up yet (no system:init), and the
// CLI's own words (as the error, as an error result, or an exit 1 after that stderr line).
export function wantsFresh(live, text) {
	return Boolean(live && winRunner() && live.resumed && !live.ended && !live.inited && live.view?.live === live && (noConversation(text) || (live.noConv && /exited with code/i.test(String(text)))));
}

// Replace `live` (resumed, transcript missing) with a fresh process. The mgr and the view are the chat's own; returns true when
// the restart was started (the caller stops handling the failure). The waiting messages (live.unsent: { content, uuid, item }, kept while
// the process had not yet started up) go to the new process with the same uuids, so the chat shows each once; they are in the new
// process's own unsent/unanswered too, and a delivery state already shown (a message sent into a running turn) is carried over, not "lost".
export function restartFresh(live, { log = console, fresh = true, note = FRESH_NOTE } = {}) {
	const v = live.view, mgr = live.mgr, unsent = live.unsent || [], inflight = [...live.inflight];
	log.error?.(`[session ${v.id.slice(0, 8)}] ${fresh ? 'no transcript to resume: starting a fresh session under the same id' : 'restarting on the host'}`);
	live.ended = true; live.wake?.(); live.inflight.clear(); // cleared first: closed() would mark them lost
	try { live.q?.close?.(); } catch {}
	const ex = live.exited; v.closing = ex; ex.finally(() => { if (v.closing === ex) v.closing = null; }); // wake() waits for this process to be gone: one writer per transcript
	live.closed('idle'); // no "stopped" note: the one below says what happened
	v.freshNext = fresh; // wake() starts the next process as a new session, once (fresh); else it resumes as usual
	Promise.resolve().then(async () => {
		v.emit({ t: 'note', text: note });
		const next = await mgr.ensureLive(v);
		for (const [id, ev] of inflight) next.inflight.set(id, ev); if (inflight.length) v.saveInflight?.(next); // kept in the chat's meta again (lib/msg-delivery.mjs)
		for (const u of unsent) { if (u.item) (next.unanswered ||= []).push(u.item); (next.unsent ||= []).push(u); next.send(u.content, u.uuid); }
	}).catch((e) => { v.emit({ t: 'error', text: `Could not start a fresh session: ${e?.message || e}` }); }).finally(() => { v.freshNext = false; });
	return true;
}

// The session is owned by one of Claude Code's own background sessions (`claude --bg`; Ben, 2026-11-06): the CLI refuses a second
// process, so nothing was sent. The messages go back as "Not sent" and the chat offers to stop the background copy (ChatManager.takeover).
export function giveBack(live, short) {
	const v = live.view, back = (live.unanswered || []).map((it) => ({ ...it, id: it.id || randomUUID(), reason: UNSENT.held }));
	if (back.length) { v.queued.unshift(...back); v.saveQueue(); }
	v.emit({ t: 'takeover', short, text: `This session is open as a Claude Code background session (${short}), so it can't run here at the same time. Your message was not sent.` });
	live.working = false;
}

// ---- a container login that does not work (Windows host mode, the Concierge on the container side) ----
// `claude auth status` never asks the server, so a stale or revoked credential  reads as logged in
// and the first turn then fails. Those failures send the Concierge to the host, for that turn and onward (lib/host-chat.mjs
// resolveHostRun moves it back once the container's credentials change).
export const AUTH_FAILURE = /API Error:? 401|"status":\s*401|status(?: code)?[: =]+401\b|HTTP 401|invalid[ _-]?(x-)?api[ _-]?key|invalid (bearer|authentication)|authentication[_ ]error|oauth token (has )?(expired|revoked)|token (has )?expired|please run \/login|not logged in|credentials? (are |have )?(invalid|expired)/i;
export const authFailure = (x) => AUTH_FAILURE.test(typeof x === 'string' ? x : String(x?.message ?? x?.result ?? ''));
export const AUTH_NOTE = `The container's Claude login did not work, so the Concierge runs on Windows for now, without its control tools. Sign the container in with: docker compose exec -it build claude auth login`;
const onContainerSide = (live) => Boolean(runnerOn() && winRunner() && live.view?.hostRun === false && live.mgr?.store?.session?.(live.view.id)?.concierge);

export function noteStderr(live, s) { if (NO_CONVERSATION.test(s)) live.noConv = true; if (AUTH_FAILURE.test(s)) live.authErr = true; }

// the process failed with `text`: restart it as a fresh session, or on the host; true when that was started (the caller stops handling it)
export function onFailure(live, text, { log = console } = {}) {
	if (wantsFresh(live, text)) return restartFresh(live, { log });
	if (live && !live.ended && live.view?.live === live && onContainerSide(live) && (authFailure(text) || (live.authErr && /exited with code/i.test(String(text))))) {
		const v = live.view;
		live.mgr.store.upsertSession(v.id, { hostSide: 'host', hostSideAt: Date.now(), hostSideWhy: 'auth' });
		v.hostRun = true; v.sideNoted = true;
		return restartFresh(live, { log, fresh: false, note: AUTH_NOTE });
	}
	return false;
}
// a result arrived: true when it was a failure that started a restart; else the messages kept for a restart are done with
export function settleSent(live, m) {
	if (!m.is_error) live.authErr = false; // one stderr line must not make a later, unrelated exit a login failure
	if (m.is_error && onFailure(live, `${m.result || ''} ${(m.errors || []).join(' ')}`)) return true;
	if (live.inited) live.unsent = [];
	return false;
}

// does this process keep what it was sent, for a restart? Only with the Windows runner on (the live service keeps nothing extra)
export const keepsSent = (live) => winRunner() && (!live.inited || live.view.hostRun === false);
