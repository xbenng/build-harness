// Chat-level usage counters (the sheet's Usage section, status.stats): finished turns and the time Claude worked, kept in the chat's meta;
// the cost is meta.costTotal (lib/chat.mjs costDelta), the SDK's cumulative US$ at API prices.
export function noteTurn(store, id, durationMs) {
	const m = store.session(id);
	store.upsertSession(id, { turnCount: (m?.turnCount || 0) + 1, workMs: (m?.workMs || 0) + (durationMs > 0 ? durationMs : 0) });
}
export const statsOf = (meta) => (meta?.turnCount > 0 ? { turns: meta.turnCount, workMs: meta.workMs || 0, cost: meta.costTotal > 0 ? meta.costTotal : null } : null);
