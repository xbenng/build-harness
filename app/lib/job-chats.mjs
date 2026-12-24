// The transcripts of scheduled claude runs (lane 3 of the cjob migration, plan 3.2: "hidden, archived chats"). `build-job exec` runs `claude -p
// --session-id <uuid>`, so the run IS an ordinary Claude Code transcript and build already lists it. After an ok run it is marked here:
// archived (out of the sidebar's main list, one tap away in Archived) and tagged origin 'job' (the sidebar row and list_chats say so, so other
// tools such as memory-dream-chats can skip it). A failed or timed-out run is not archived: it stays in the main list for him to see.
// A guarded run (untrusted_input; delta audit DJOB-2) is marked on every outcome with guarded and mode 'dontAsk': its transcript holds text from
// outside, so build refuses to continue, fork or wake it (lib/chat.mjs wake, fork and message: GUARDED), and the entry is never pruned while its transcript exists.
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
// a guarded run's lock (guarded + mode 'dontAsk') counts as ours too, never a mode he picked for some other chat
const lockKey = (k, m) => m.guarded === true && (k === 'guarded' || (k === 'mode' && m.mode === 'dontAsk'));
const ours = (m) => m?.origin === 'job' && Object.keys(m).every((k) => OURS.has(k) || lockKey(k, m)); // our own earlier mark
const inUse = (m) => Boolean(m) && !ours(m) && Object.keys(m).some((k) => !BARE.has(k) && !lockKey(k, m));
const KEEP_CHATS = KEEP_RUNS; // store entries kept per job: as many as run records

/* Archive one job run's chat. chat: the chat manager (store, listCache, pingFeed); accounts: the profile names; find(id, cwd, account) -> the
   transcript's path or null (default: build's own lookup under the account's config folder, bounded). Idempotent. -> true when something changed.
   Refused (throws, 404/409): a session with no transcript under the claimed account (a stale record or a made-up id must not create a ghost row),
   and an existing chat with any trace of use: an origin, a title, a pin, a message of his, another account. Only a missing or bare store entry is taken.
   guarded (a run that read untrusted input; delta audit DJOB-2): the lock (guarded, mode 'dontAsk'; lib/guarded-chat.mjs) goes on FIRST, on any
   entry and with or without a transcript, since it only narrows what the chat may do; a chat in use or a missing transcript then only skips the
   archiving, never the lock. pending: the lock alone, set before the acting pass starts (no transcript yet, no origin, no lastUserAt: a run that
   never writes one leaves an entry the list never shows). ok false: not archived (a failed run stays in the main list). */
export async function markJobChat(chat, accounts, { session, account, cwd = null, job = null, at = Date.now(), ok = true, guarded = false, pending = false }, { find = transcriptPathAsync, timeoutMs = 5000 } = {}) {
	if (!UUID.test(String(session || ''))) throw Object.assign(new Error('session must be a session id'), { status: 400 });
	const id = String(session).toLowerCase(), cur = chat.store.session(id);
	// the lock needs no account (a profile the server does not know yet only skips the archiving). Never on a chat build or the concierge made: a job's
	// session is a fresh id, so that is a wrong id, and a lock cannot be undone from the page
	if (guarded && (['build', 'concierge'].includes(cur?.origin) || cur?.concierge)) throw Object.assign(new Error('that is a chat build made, not a job\'s run; not locked'), { status: 409 });
	let locked = false;
	if (guarded && !(cur?.guarded === true && cur.mode === 'dontAsk')) { chat.store.upsertSession(id, { guarded: true, mode: 'dontAsk' }); locked = true; chat.listCache = chat.listing = null; chat.pingFeed?.(); console.log(`[jobs] locked ${id}${job ? ` (job ${job})` : ''}: a guarded run's chat`); }
	if (pending) return locked;
	if (!accounts.includes(account)) throw Object.assign(new Error(`unknown account "${account}"`), { status: 400 });
	if (job != null && !NAME_RE.test(String(job))) throw Object.assign(new Error('bad job name'), { status: 400 });
	if (cur?.origin === 'job' && (cur.archived || ok === false)) return locked; // done already
	if (inUse(cur)) { if (guarded) return locked; throw Object.assign(new Error('that chat is already in use; not touched'), { status: 409 }); }
	const file = await bounded(Promise.resolve(find(id, cwd || '', account, ...(guarded ? [{ unreadable: undefined }] : []))), timeoutMs, 'transcript lookup').catch(() => undefined); // undefined: could not tell
	// a guarded run that wrote no transcript (claude failed to start, was killed first): nothing to lock, so a lock-only entry goes (only on a definite "none")
	if (file === null && guarded) { const m = chat.store.session(id); if (m && Object.keys(m).every((k) => BARE.has(k) || lockKey(k, m))) { delete chat.store.data.sessions[id]; chat.store.saveSoon?.(); } return true; }
	if (!file) { if (guarded) return locked; throw Object.assign(new Error(`no transcript for ${id} under account ${account}`), { status: 404 }); }
	if (inUse(chat.store.session(id))) { if (guarded) return locked; throw Object.assign(new Error('that chat is already in use; not touched'), { status: 409 }); } // used while we looked
	// lastUserAt keeps the entry alive in the list while its transcript is not read yet (lib/chat.mjs drops a store entry nobody spoke to)
	chat.store.upsertSession(id, { origin: 'job', ...(ok === false ? {} : { archived: true }), account, ...(cwd ? { cwd: String(cwd) } : {}), ...(job ? { jobName: String(job) } : {}), lastUserAt: Number(at) || Date.now() });
	if (job) pruneJobChats(chat, String(job), KEEP_CHATS, { find, timeoutMs }).catch((e) => console.error('[jobs] prune', e.message)); // not awaited: the route answers at once
	chat.listCache = chat.listing = null; chat.pingFeed?.();
	return true;
}

/* The server clock's claude -p run (lib/jobs-builtin.mjs): an ok one filed under Archived, a guarded one marked on every outcome; pending: the
   lock before the acting pass (runClaudeJob beforeAct). Never throws. */
export async function markRunChat(jobs, name, out, start, { pending = false } = {}) {
	if (!out.session_id || !jobs.chat?.store || !(out.guarded || (out.ok && out.account))) return false; // the lock needs no account
	try { return await markJobChat(jobs.chat, jobs.accounts, { session: out.session_id, account: out.account, cwd: out.cwd, job: name, at: start, ok: Boolean(out.ok), guarded: Boolean(out.guarded), pending }, jobs.findTranscript ? { find: jobs.findTranscript } : {}); }
	catch (e) { console.error(`[jobs] ${name}: could not mark its run's chat: ${e.message}`); return false; }
}

/* Drop the store entries of a job's chats beyond the newest KEEP_CHATS (run records are kept to the same number, so an entry outlives
   its record never). Only entries with origin 'job' and that job's name are looked at. The transcript stays; it shows as a plain job run again. */
export async function pruneJobChats(chat, job, keep = KEEP_CHATS, { find = transcriptPathAsync, timeoutMs = 5000, look = 5 } = {}) {
	await new Promise((r) => setImmediate(r)); // off the marking call's turn
	const mine = Object.entries(chat.store.data.sessions).filter(([, m]) => m?.jobName === job && ours(m)).sort((a, b) => (b[1].lastUserAt || 0) - (a[1].lastUserAt || 0));
	// a guarded entry is the only thing that keeps its transcript from resuming with every tool: it goes only once the transcript is gone (Claude Code's
	// own clean-up), and only the `look` oldest are checked per call (one lookup each, bounded), so a job that runs every few minutes costs a few stats a run
	const over = mine.slice(keep), drop = over.filter(([, m]) => !m.guarded);
	for (const [id, m] of over.filter(([, m]) => m.guarded).slice(-look)) if (!(await bounded(Promise.resolve(find(id, m.cwd || '', m.account, { unreadable: 'unknown' })), timeoutMs, 'transcript lookup').catch(() => 'unknown'))) drop.push([id, m]); // a stalled or unreadable lookup keeps it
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
			let r; try { r = JSON.parse(await fs.readFile(path.join(dir, f), 'utf8')); } catch { continue; } // state-ok: run records, read only
			if (!(r.ok || r.guarded) || r.skipped || !r.session_id || !r.account || !((r.start || 0) * 1000 > now - maxAgeMs)) continue; // a claude run that went ok, or any guarded one (build-job records the account)
			for (const session of new Set([r.extract?.session, r.session_id].filter(Boolean))) try { if (await markJobChat(chat, accounts, { session, account: r.account, cwd: r.cwd, job: name, at: Math.round(r.start * 1000), ok: Boolean(r.ok), guarded: Boolean(r.guarded) }, find ? { find } : {})) n++; } catch {} // the same checks as the route: no transcript or a used chat is skipped
		}
	}
	if (n) log(`[jobs] filed ${n} scheduled claude run(s) under Archived (origin job)`);
	return n;
}
