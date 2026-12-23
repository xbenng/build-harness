// The transcripts of scheduled claude runs (lane 3 of the cjob migration, plan 3.2: "hidden, archived chats"). `build-job exec` runs `claude -p
// --session-id <uuid>`, so the run IS an ordinary Claude Code transcript and build already lists it. After an ok run it is marked here:
// archived (out of the sidebar's main list, one tap away in Archived) and tagged origin 'job' (the sidebar row and list_chats say so, so other
// tools such as memory-dream-chats can skip it). A failed or timed-out run is never marked: it stays in the main list for him to see.
// Two ways in (both run the same checks): the control socket (POST /api/jobs/chat-mark, from build-job right after the run) and, for a run that finished while build was
// down, a catch-up at start that reads the newest few run records of every job (bounded, async, once; never on the request path).
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { NAME_RE } from './jobs-builtin.mjs';
import { KEEP_RUNS, bounded } from './job-exec.mjs';
import { transcriptPathAsync } from './transcripts.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// entries build keeps for any chat it has merely seen: nothing a user did lives in these keys
const BARE = new Set(['createdAt', 'seenAt']);
// what markJobChat itself writes: an entry with any other key (a title, a pin, a message of his) is his and is never pruned
const OURS = new Set(['origin', 'archived', 'account', 'cwd', 'jobName', 'lastUserAt', 'createdAt', 'seenAt']);
const KEEP_CHATS = KEEP_RUNS; // store entries kept per job: as many as run records

/* Archive one job run's chat. chat: the chat manager (store, listCache, pingFeed); accounts: the profile names; find(id, cwd, account) -> the
   transcript's path or null (default: build's own lookup under the account's config folder, bounded). Idempotent. -> true when something changed.
   Refused (throws, 404/409): a session with no transcript under the claimed account (a stale record or a made-up id must not create a ghost row),
   and an existing chat with any trace of use: an origin, a title, a pin, a message of his, another account. Only a missing or bare store entry is taken. */
export async function markJobChat(chat, accounts, { session, account, cwd = null, job = null, at = Date.now() }, { find = transcriptPathAsync, timeoutMs = 5000 } = {}) {
	if (!UUID.test(String(session || ''))) throw Object.assign(new Error('session must be a session id'), { status: 400 });
	if (!accounts.includes(account)) throw Object.assign(new Error(`unknown account "${account}"`), { status: 400 });
	if (job != null && !NAME_RE.test(String(job))) throw Object.assign(new Error('bad job name'), { status: 400 });
	const id = String(session).toLowerCase(), cur = chat.store.session(id);
	if (cur?.origin === 'job' && cur.archived) return false; // done already
	if (cur && (Object.keys(cur).some((k) => !BARE.has(k)))) throw Object.assign(new Error('that chat is already in use; not touched'), { status: 409 });
	const file = await bounded(Promise.resolve(find(id, cwd || '', account)), timeoutMs, 'transcript lookup').catch(() => null);
	if (!file) throw Object.assign(new Error(`no transcript for ${id} under account ${account}`), { status: 404 });
	if (chat.store.session(id) && Object.keys(chat.store.session(id)).some((k) => !BARE.has(k))) throw Object.assign(new Error('that chat is already in use; not touched'), { status: 409 }); // used while we looked
	// lastUserAt keeps the entry alive in the list while its transcript is not read yet (lib/chat.mjs drops a store entry nobody spoke to)
	chat.store.upsertSession(id, { origin: 'job', archived: true, account, ...(cwd ? { cwd: String(cwd) } : {}), ...(job ? { jobName: String(job) } : {}), lastUserAt: Number(at) || Date.now() });
	if (job) await pruneJobChats(chat, String(job));
	chat.listCache = chat.listing = null; chat.pingFeed?.();
	return true;
}

/* Drop the store entries of a job's chats beyond the newest KEEP_CHATS (run records are kept to the same number, so an entry outlives
   its record never). Only entries with origin 'job' and that job's name are looked at. The transcript stays; it shows as a plain job run again. */
export async function pruneJobChats(chat, job, keep = KEEP_CHATS) {
	await new Promise((r) => setImmediate(r)); // off the marking call's turn
	const mine = Object.entries(chat.store.data.sessions).filter(([, m]) => m?.origin === 'job' && m.jobName === job && Object.keys(m).every((k) => OURS.has(k))).sort((a, b) => (b[1].lastUserAt || 0) - (a[1].lastUserAt || 0));
	const drop = mine.slice(keep);
	for (const [id] of drop) delete chat.store.data.sessions[id];
	if (drop.length) chat.store.saveSoon?.();
	return drop.length;
}

/* On start: mark the ok claude runs that build-job could not tell build about. The records are DATA_DIR/jobs-state/<name>/runs/<id>.json; only the
   newest `perJob` of each job inside `maxAgeMs` are read (a job that ran 48 times a day does not cost a rescan), one job after the other. */
export async function catchUpJobChats(chat, { stateDir, accounts, perJob = 5, maxAgeMs = 14 * 86400_000, now = Date.now(), log = console.log, find }) {
	let names = []; try { names = (await fs.readdir(stateDir, { withFileTypes: true })).filter((e) => e.isDirectory() && NAME_RE.test(e.name)).map((e) => e.name); } catch { return 0; }
	let n = 0;
	for (const name of names) {
		const dir = path.join(stateDir, name, 'runs');
		let files = []; try { files = (await fs.readdir(dir)).filter((f) => f.endsWith('.json')).sort().slice(-perJob); } catch { continue; }
		for (const f of files) {
			let r; try { r = JSON.parse(await fs.readFile(path.join(dir, f), 'utf8')); } catch { continue; }
			if (!r.ok || r.skipped || !r.session_id || !r.account || !((r.start || 0) * 1000 > now - maxAgeMs)) continue; // only a claude run that went ok (build-job records the account)
			for (const session of new Set([r.extract?.session, r.session_id].filter(Boolean))) try { if (await markJobChat(chat, accounts, { session, account: r.account, cwd: r.cwd, job: name, at: Math.round(r.start * 1000) }, find ? { find } : {})) n++; } catch {} // the same checks as the route: no transcript or a used chat is skipped
		}
	}
	if (n) log(`[jobs] filed ${n} scheduled claude run(s) under Archived (origin job)`);
	return n;
}
