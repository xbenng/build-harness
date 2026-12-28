/* Idle compaction (issue #159). Claude Code compacts a big conversation that has sat idle for about 54 minutes, while the 1 h prompt
   cache is still warm, so the summary is cheap and the next message starts small. It does that in its own terminal and IDE sessions
   only: a session it runs for an SDK host never does (checked on Claude Code 2.1.358: a 58-minute idle at 358k tokens, no compaction).
   So build does it itself: a chat over IDLE_COMPACT_MIN_TOKENS that has been idle IDLE_COMPACT_MIN minutes, with nothing running or
   queued, gets the Compact-and-keep-a-note message (compactNow), and the row says "while idle". Once per idle stretch; never for a chat
   whose automatic compaction is off, or a local model. Called from ChatManager.sweep() (once a minute); nothing runs at import. */
import { idleCompactConfig } from './config.mjs';
import { compactNow } from './compaction.mjs';
import { workTasks } from './failover.mjs';

const CFG = idleCompactConfig();
const AFTER_OWN_MS = 10 * 60_000; // activity this soon after build's own idle compaction is that compaction's turn, not a new stretch

// -> true when this chat should be compacted now
export function idleDue(live, meta = {}, now = Date.now(), cfg = CFG) {
	if (!cfg.on || !live || live.ended || live.local || !live.q) return false;
	if (live.working || live.pending?.size || workTasks(live).length || live.view?.queued?.length) return false; // a Monitor alone does not count (it waits, it does not work)
	if (now - live.lastActivity < cfg.minMs) return false;
	if (live.compact?.value === 'off') return false; // the chat asked never to compact by itself
	if (!(Number(meta.context?.used) >= cfg.minTokens)) return false;
	if (live.idleSentAt && live.lastActivity - live.idleSentAt < AFTER_OWN_MS) return false; // already done for this stretch
	return true;
}

// the sweep's call: send it when due. -> a promise of the compactNow result, or null when not due
export function idleCompact(mgr, v, now = Date.now(), cfg = CFG) {
	const live = v.live;
	if (!idleDue(live, mgr.store.session(v.id) || {}, now, cfg)) return null;
	live.idleSentAt = now;
	if (live.compact) live.compact.nextTrigger = 'idle'; // onBoundary labels the compaction that follows
	console.log(`[compact] ${v.id.slice(0, 8)} idle ${Math.round((now - live.lastActivity) / 60_000)} min: compacting while the cache is warm`);
	return compactNow(mgr, v, { note: true }).catch((e) => { if (live.compact) live.compact.nextTrigger = null; console.error('[compact] idle', v.id.slice(0, 8), e?.message || e); return null; });
}
