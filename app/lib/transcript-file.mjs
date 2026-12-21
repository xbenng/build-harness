// "This chat's transcript file" for the features that read one on build's own disk (issue #32): get_chat_summary, /rename with no
// name, the automatic short title (lib/shorttitle.mjs) and ask_chat. A chat here: its file (mgr.pathFor), at once. A chat on a paired
// machine: a promise of build's copy (TranscriptCache in lib/remote-machine.mjs, the copy opening the chat reads), brought up to date
// first while the machine is online; offline, the copy kept for search (lib/remote-search.mjs), if any. null: nothing to read.
import { isRemote } from './machine.mjs';

export function transcriptFileOf(mgr, v) {
	if (!isRemote(v.machine)) return mgr.pathFor(v.id, v.cwd, v.account) || null;
	const m = mgr.machineOf(v);
	const kept = async () => (await m.searchFile?.(v.id).catch?.(() => null)) || null;
	if (!m?.cache || !m.online) return kept();
	return m.cache.pull(v.id).then((r) => r?.file || null, kept);
}
