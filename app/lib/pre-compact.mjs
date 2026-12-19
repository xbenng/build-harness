/* A chat's history from before its compactions (task board, 2026-12-18: "the whole conversation history seems to be disappearing").
   The SDK's getSessionMessages returns only the chain since the LAST compact_boundary (0.3.351, checked on five compacted transcripts:
   473 messages on disk, 4 returned), so a chat read back from disk (a restart, an evicted view, a chat compacted in a terminal) showed
   only what came after its newest compaction. The transcript still holds everything: each compact_boundary starts a new chain
   (parentUuid null) and points back with logicalParentUuid to the last message before it.
   earlierMessages walks that back from the first message the SDK returned, through every earlier boundary, and gives the messages in
   the SDK's SessionMessage shape, oldest first, each segment's compact summary included (normalize turns it into the compaction row).
   For display only: the resumed process has just the summary, and a rewind to before a compaction stays refused (ChatManager.point). */
import { createReadStream } from 'node:fs';
import { isRemote } from './machine.mjs';

export const EARLIER_MAX = 5000; // messages, newest kept: the page's log holds 6000 events at most anyway (chat.mjs MAX_EVENTS)

// a transcript line → what the SDK's reader returns for it (the line's own fields; `message` untouched)
const asSessionMessage = (o) => ({ type: o.type, uuid: o.uuid, session_id: o.sessionId, message: o.message, parent_tool_use_id: null, parent_agent_id: null,
	...(o.isCompactSummary ? { isCompactSummary: true } : {}), ...(o.isMeta ? { is_meta: true } : {}), ...(o.timestamp ? { timestamp: o.timestamp } : {}) });

// a file's lines, split on "\n" only: readline also splits on U+2028/U+2029, which transcript text holds (a JSON string may carry them raw)
async function* lines(file) {
	let rest = '';
	for await (const chunk of createReadStream(file, { encoding: 'utf8' })) {
		const buf = rest + chunk; let from = 0, i;
		while ((i = buf.indexOf('\n', from)) >= 0) { yield buf.slice(from, i); from = i + 1; }
		rest = buf.slice(from);
	}
	if (rest) yield rest;
}

/* Claude Code keeps a compaction's last few messages verbatim (compactMetadata.preservedSegment: headUuid..tailUuid, anchorUuid = the summary).
   On disk they stay where they were (the head's parentUuid points into the old chain, the boundary's logicalParentUuid is the tail) and
   the next message hangs off the tail; readers re-link the head after the summary. The walk does the same: from the head it goes to the
   summary, and from that boundary on to the head's old parent, so the kept messages show once, after the compaction row, as live. */

/* file: the transcript; firstUuid: the first message getSessionMessages returned. -> SessionMessage[] from before the compaction that
   chain starts at ([] when it starts at no compaction, or on any read error). */
export async function earlierMessages(file, firstUuid, { max = EARLIER_MAX } = {}) {
	if (!file || !firstUuid) return [];
	const nodes = new Map(); // uuid -> { p: parentUuid, b: a boundary's { lp: logicalParentUuid, head, anchor }, m: the message if it is one to show }
	const heads = new Map(); // a preserved segment's head -> its boundary's uuid
	try {
		for await (const line of lines(file)) {
			if (!line.includes('"uuid"')) continue;
			let o; try { o = JSON.parse(line); } catch { continue; }
			if (!o?.uuid) continue;
			let b = null;
			if (o.type === 'system' && o.subtype === 'compact_boundary') {
				const seg = o.compactMetadata?.preservedSegment, ok = seg && typeof seg.headUuid === 'string' && typeof seg.anchorUuid === 'string';
				b = { lp: o.logicalParentUuid || null, ...(ok ? { head: seg.headUuid, anchor: seg.anchorUuid } : {}) };
				if (ok) heads.set(seg.headUuid, o.uuid);
			}
			const show = (o.type === 'user' || o.type === 'assistant') && !o.isSidechain && o.message;
			nodes.set(o.uuid, { p: o.parentUuid || null, b, m: show ? asSessionMessage(o) : null });
		}
	} catch { return []; }
	// one step back: a preserved head goes to its summary, a boundary past its kept messages (or to its last message), else the parent
	const back = (id, n) => {
		const hb = heads.get(id), hbn = hb && nodes.get(hb);
		if (hbn?.b?.anchor && nodes.has(hbn.b.anchor) && hbn.b.anchor !== id) return hbn.b.anchor;
		if (n.b) return n.b.head && nodes.has(n.b.head) ? nodes.get(n.b.head).p : n.b.lp;
		return n.p;
	};
	// up to the root of the chain the SDK returned: a boundary, or the conversation's start
	let cur = firstUuid, root = null; const seen = new Set();
	while (cur && !seen.has(cur) && nodes.has(cur)) { seen.add(cur); root = nodes.get(cur); if (root.b) break; cur = back(cur, root); }
	if (!root?.b) return [];
	// back through the earlier segments
	const out = []; cur = back(null, root);
	while (cur && !seen.has(cur) && out.length < max) {
		const n = nodes.get(cur); if (!n) break;
		seen.add(cur); if (n.m) out.push(n.m);
		cur = back(cur, n);
	}
	return out.reverse();
}

// ChatManager.loadHistory: the SDK's chain with what came before it in front. A paired machine's chat (lib/machine.mjs isRemote) is
// read from build's whole copy of its transcript (lib/remote-machine.mjs TranscriptCache: the SDK call just brought it up to date)
export async function withEarlier(mgr, v, msgs) {
	if (!msgs.length) return msgs;
	const file = isRemote(v.machine) ? (await mgr.machineOf(v).cache?.pull(v.id).catch(() => null))?.file : mgr.pathFor(v.id, v.cwd, v.account);
	if (!file) return msgs;
	const earlier = await earlierMessages(file, msgs[0].uuid);
	return earlier.length ? earlier.concat(msgs) : msgs;
}
