// Restarting a chat's claude process so that it picks up what it reads only when it starts: MCP servers, plugins, skills, hooks,
// settings.json, a changed login. The conversation stays: the new process resumes the same transcript. Nothing is ever
// cut: a chat that works, asks something or has background work is restarted when that is over (view.restartWanted), at the latest with
// its next message (lib/chat.mjs deliver). The flag is not kept on disk: a restart of build gives every chat a new process anyway.
const NOTE = 'Claude restarted with the current settings, MCP servers, plugins and skills. The conversation is unchanged.';

// why it cannot be restarted this moment, or null. busy: lib/chat.mjs busyWhy
const waits = (v, busy) => busy(v.live, { deep: true }) || (v.starting || v.waking ? 'starting' : v.queued.some((q) => q.reason !== 'held') ? 'messages waiting' : null);
export const restartDue = (v, busy) => Boolean(v.restartWanted && v.live && !busy(v.live, { deep: true }));

async function now(mgr, v, wake) {
	v.restartWanted = false;
	const had = Boolean(v.live); await v.live?.sleep('idle');
	if (!wake) { v.pushStatus(); return { ok: true, state: 'asleep' }; }
	const r = await mgr.prewarm(v); // 'held' (build is about to restart), 'busy' (a message got in first): that start is a new process as well
	if (r === 'refused') throw Object.assign(new Error('This instance may only run sessions inside its scratch folder.'), { status: 403 });
	if (had && (r === 'woke' || r === 'live')) v.emit({ t: 'note', text: NOTE });
	return { ok: true, state: r === 'woke' || r === 'live' ? 'restarted' : 'next message' };
}
// wake: start the new process at once (one chat, with someone looking at it); false: with its next message
export async function restartChat(mgr, v, { busy, wake = true }) {
	const why = v.live || v.starting || v.waking ? waits(v, busy) : null;
	if (why) { v.restartWanted = true; v.pushStatus(); return { ok: true, queued: true, why }; }
	return now(mgr, v, wake);
}
// a turn has ended: true when the restart it was waiting for takes over (it hands out waiting messages itself, to the new process)
export function restartAfterTurn(mgr, v, busy) {
	if (!restartDue(v, busy)) return false;
	setTimeout(() => (restartDue(v, busy) ? now(mgr, v, true) : Promise.resolve()).catch((e) => console.error('[restart-chat]', v.id.slice(0, 8), e.message)).finally(() => mgr.drain(v)), 0); // not from inside the old process's own message loop
	return true;
}
// every running chat `match(v)` names: { restarted, queued }
export async function restartAll(mgr, match, { busy }) {
	const n = { restarted: 0, queued: 0 };
	for (const v of [...mgr.views.values()]) if (v.live && !v.live.ended && match(v)) n[(await restartChat(mgr, v, { busy, wake: false })).queued ? 'queued' : 'restarted']++;
	return n;
}
