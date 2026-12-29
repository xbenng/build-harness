// Chat prototype: drives Claude Code through the Agent SDK and turns its message
// stream into a small, replayable event log per session that the phone renders.
//
// One View per session someone is looking at or that is awake. A View owns the
// event log (the single thing clients consume, over SSE, resumable by seq). A
// Live is the running `claude` process behind a View; it exists only while the
// session is awake. Asleep sessions cost nothing: the transcript on disk is the
// session, and the next message wakes it in about two seconds.

import { nameChat, summarizeChat } from './autoname.mjs'; import { noteTurn, statsOf } from './chat-stats.mjs'; import { refuseGuarded } from './guarded-chat.mjs'; // a guarded job's run is never continued, forked, woken or summarized
import { query, startup, listSessions, getSessionInfo, getSessionMessages, getSubagentMessages, renameSession, forkSession } from '@anthropic-ai/claude-agent-sdk';
import { randomUUID, createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { watchFile, existsSync, mkdirSync, writeFileSync, readFileSync, readdirSync, renameSync, copyFileSync, unlinkSync, cpSync, rmSync, statSync, openSync, readSync, closeSync, appendFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createReadStream, createWriteStream, promises as fsp } from 'node:fs';
import { createInterface } from 'node:readline';
import { checkDanger } from './danger.mjs';
import { analyze as analyzePermission, lastSaid, enabled as permCheckOn } from './permcheck.mjs'; import { findToolInput } from './task-summary.mjs';
import { scriptServer, scriptSteps, SCRIPT_TOOL } from './script.mjs';
import { askTools, ASK_TOOLS, SERVER_TIMEOUT_MS } from './asktools.mjs';
import { wakeTools, WAKE_TOOLS, BUILD_DISALLOWED } from './waketools.mjs'; import { turnTools, TURN_TOOLS } from './turntools.mjs'; import { jobTools, JOB_TOOLS, jobHook } from './jobtools.mjs'; import { sideTasksOf } from './sidetasks.mjs';
import { desktopTools, DESK_TOOLS } from './desktoptools.mjs';
import { parseNote as parseFollowNote, followNote } from './follows.mjs'; import { stripReminders } from './reminders.mjs'; import { SHARE_NOTE } from './desk-share.mjs';
import { SECRET_TOOL, SECRET_NOTE, sweepRam } from './secrets.mjs';
import { MCP_SCRIPT } from './concierge.mjs'; import { CommandMemory } from './commands.mjs'; import { retitleOnce, staleCheck, queuedRename, folderOf } from './shorttitle.mjs';
import { MemLog, isMemoryPath } from './memlog.mjs';
import { LIST_CACHE_MS, hostHistoryConfig } from './config.mjs'; import { applyProgress, expireBars, pollRemote } from './remote-progress.mjs'; import { hostHistoryFrom, mapCwd, hostCwd } from './host-history.mjs'; import { LOCAL_OPTIONS, noLocalThere, isLocal, wantsLocal, startLocal, localMismatch, switchLater, withLocal } from './local-llm.mjs'; import { searchTools, SEARCH_TOOLS } from './searchtool.mjs';
import { Prompts, kindOf, kindsOf, msgModeNote, VIA } from './prompts.mjs';
import { MEETING_REMINDER } from './meeting.mjs'; import { takeHeardNote } from './voice-heard.mjs';
import { runnerSpawner, claudeExec } from './scope.mjs'; import { onHost, hostStart, chatEnv, hostBuildctl, hostCtlEnd } from './host-chat.mjs'; import { noteStderr, onFailure, settleSent, keepsSent, giveBack } from './fresh-start.mjs';
import { WorkflowWatch, parseLaunch, sessionFolder, readAgentMessages } from './workflow-watch.mjs';
import { Spares, spareName, isSpare, refusalOf, dropLimitWakes, retryAfterOf } from './spares.mjs'; import { failover, tasksRunning, workTasks, spareLabel, SPARE_KEEPS } from './failover.mjs'; import { liveUsage, pushUsage, refreshUsage } from './usage-live.mjs'; import { noteWithTimes, fmtAt } from './local-times.mjs';
import { baseEnv, taskTools } from './bootenv.mjs'; import { LocalMachine, MissingMachine, isRemote } from './machine.mjs'; import { transcriptFileOf } from './transcript-file.mjs'; import { adoptMachine, keepMachine, foundAway } from './machine-adopt.mjs'; // the computer a chat runs on (docs/dev/remote-machines.md)
import { DirCache, onNas } from './nas.mjs';
import { SessionIndex } from './session-index.mjs';
import * as AK from './asks.mjs'; import { withdrawStale, checkOnStart, STALE_REASON } from './stale-cards.mjs'; // cards whose turn left the conversation
import { vaultTools, vaultHook, VAULT_TOOLS } from './vaulttools.mjs'; import { remoteHook } from './remotetools.mjs'; import { preToolUse } from './pretooluse.mjs';
import { askDeclineText, askDoneEv, askAnswerText, answersText, secretCard } from './asks.mjs';
import * as RH from './restart-hold.mjs';
import { UNSENT } from './restart-hold.mjs'; import { restartChat, restartAfterTurn, restartAll, restartDue } from './restart-chat.mjs'; import { startCompact, compactStale, compactStatus, onBoundary, fillCompact, CompactLog } from './compaction.mjs'; import { idleCompact } from './idle-compact.mjs'; import { withEarlier } from './pre-compact.mjs'; import { trackMidTurn, onLifecycle, onResult, onClosed, holdInflight, inflightItems, requeue, strayInflight, dropRead, dropReadIn, readAlready, readAfterAll } from './msg-delivery.mjs';
import { PUBLIC_ORIGIN, USER_NAME, USER_S, cap, reEsc } from './site.mjs';
import { HueBag, markOf } from './marks.mjs'; export { cleanMark, markOf } from './marks.mjs';
export { askDeclineText, askDoneEv, askAnswerText, answersText };
import { Feed, sseWrite } from './feed.mjs'; import { subThinkPace, clearSubThink } from './sub-think.mjs'; import { injItem, injRemember, injTag, userPreview, qtRemember, qtTag } from './injected-tag.mjs'; import { qtWrap, qtBody, qtFlat } from '../public/js/injected.js'; // injected-tag: build's own messages in a chat, told from the user's
import { setAccountDir, userTitle, mirrorAgentName, transcriptPath, transcriptPathAsync, moveSync, setScratch, isAppSession, projectName, jobOf, jobTitle, lastMessageAt, tailText, tailPreview, hasWords } from './transcripts.mjs'; import { pendingOf } from './pending-move.mjs';
import { guard } from './shutdown.mjs'; // timer callbacks: a throw is logged, not a crash

const SLEEP_AFTER_MS = Number(process.env.SLEEP_AFTER_MS || 90 * 60_000); // 30 minutes at first; 90 since #157, past Claude Code's idle compaction (about 54 idle minutes, before the 1 h prompt cache expires)
// How many chats may work at once. Sean's build: 3 ("two or three"). Ben, 2026-11-17: "let it do up to unlimited, but make it settable
// in settings": no limit unless the unit sets MAX_WORKING or he picks a number in App Settings (kept in prefs.json, applied
// by setMaxWorking at boot and on change). Infinity = no limit. The service's memory cap is what really bounds it.
let MAX_WORKING = Number(process.env.MAX_WORKING) > 0 ? Number(process.env.MAX_WORKING) : Infinity;
export const maxWorking = () => MAX_WORKING;
export function setMaxWorking(n) { n = Math.floor(Number(n)); MAX_WORKING = n > 0 ? Math.min(n, 99) : Infinity; return MAX_WORKING; }
const RESTART_NOTE = 'build restarts for an update as soon as the work already running finishes. This message goes out by itself right after. To send it now anyway, tap ↑ on it: the restart then waits for that turn too.';
const MAX_EVENTS = 6000;
const CLIP = 20_000;
const HOME = os.homedir();
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']; // the SDK's EffortLevel

// Accounts (Ben, 2026-11-06): one page for both Claude logins on this box. ACCOUNTS="personal:,work:/home/me/.claude-work";
// an empty dir means Claude Code's default (~/.claude, with CLAUDE_CONFIG_DIR unset: setting it to ~/.claude would move
// ~/.claude.json inside the folder). The SDK's session helpers read CLAUDE_CONFIG_DIR from process.env on every call,
// so they run one at a time with the env switched to the session's account; a running claude gets it via options.env.
export const ACCOUNTS = (process.env.ACCOUNTS || 'personal:').split(',').map((x) => x.trim()).filter(Boolean).map((x) => { const i = x.indexOf(':'); const name = i < 0 ? x : x.slice(0, i); const dir = i < 0 ? '' : x.slice(i + 1); return { name, dir: dir ? dir.replace(/^~(?=\/)/, HOME) : null }; });
export const DEFAULT_ACCOUNT = ACCOUNTS[0].name;
const acctDir = (name) => (ACCOUNTS.find((a) => a.name === name) || ACCOUNTS[0]).dir;
setAccountDir(acctDir);
export function accountEnv(name) { const env = baseEnv(); delete env.CLAUDE_CONFIG_DIR; const d = acctDir(name); if (d) env.CLAUDE_CONFIG_DIR = d; return env; }
const execFileP = promisify(execFile);
let sdkChain = Promise.resolve();
export function inAccount(name, fn, dir) { // dir: another config folder instead of the profile's (a remote machine's transcript cache, lib/remote-machine.mjs)
	const run = sdkChain.then(async () => {
		const prev = process.env.CLAUDE_CONFIG_DIR; const d = dir ?? acctDir(name);
		if (d) process.env.CLAUDE_CONFIG_DIR = d; else delete process.env.CLAUDE_CONFIG_DIR;
		try { return await fn(); } finally { if (prev === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = prev; }
	});
	sdkChain = run.catch(() => {});
	return run;
}

// The phone, voice and concierge prompts and the conversation on/off notes live in lib/prompts.mjs: segments Ben edits in
// App Settings (Ben, 2026-11-19), with each chat's own prompt added on.

const clip = (s, n = CLIP) => (typeof s === 'string' && s.length > n ? s.slice(0, n) + `\n… (${s.length - n} more characters)` : s);
/* Question cards that do not block (Ben, 2026-11-19: "questions should be asynchronous, so they don't block other chats; messages
   shouldn't get stuck behind a question; each question should wait to be answered whenever Ben gets to it"). AskUserQuestion
   from the chat's own Claude returns at once with ASK_POSTED_MSG (a deny, so the CLI writes it as the tool result); the card is
   kept in meta.asks[tool_use id] = { state: open|answered|dismissed, questions, … } and stays answerable across turns, sleeps
   and restarts. Answering it sends the answers as a hidden message starting with ASK_ANSWER (into the running turn when Claude
   is working, else as a new turn). A subagent's question still blocks: its answer could not reach it as a message. */
export const ASK_POSTED = 'Question card posted.';
/* Blocking is the agent's choice, per card (Ben, 2026-11-19: "optionally block on a timer or indefinitely"; "outstanding question
   cards should be cancellable by the agent"): build's wait_for_answer tool (lib/asktools.mjs) holds the turn until he answers,
   declines or the timer runs out (no timer: until he answers), and cancel_question withdraws a card he has not answered yet.
   While a wait holds the turn the chat is requires_action, like the old blocking card; the answer then comes back as the tool's
   result instead of a message. A wait that times out leaves the card open, and the answer arrives as a message as usual. */
const askPostedMsg = (id) => `${ASK_POSTED} Card id: ${id}. Your questions now wait as a card in ${USER_S} chat. Asking does not hold up the chat: they answer whenever they get to it, possibly much later, and they can keep sending you other messages meanwhile. Their answers will arrive as a new message beginning "${cap(USER_NAME)} answered your question card" (or "${cap(USER_NAME)} declined to answer your question card" if they choose not to). Until then carry on with anything that does not depend on them; if nothing is left, say in a line what you are waiting for and end your turn. If the question stops mattering (you found the answer yourself, the plan changed), withdraw the card with mcp__build__cancel_question. Do not ask the same questions again, and do not act as if they had already answered.`;
export const ASK_ANSWER = new RegExp(`^${reEsc(cap(USER_NAME))} (?:answered|declined to answer) your question card \\[([\\w-]+)\\]`);
// The PreToolUse part of secret forms (lib/secrets.mjs), for Live.dangerHook: note whether a subagent made a request_secret call
// (it waits for Ben then), and refuse Read of a file Ben saved through a form, which would put the value in context (a command
// that uses the file by its path is fine; so is Grep over a folder holding one: only Read or Grep of the file itself is refused).
// `live` = { secretCalls, mgr, view }. Answers the hook output, or null.
export async function secretHook(live, input) {
	if (input.tool_name === SECRET_TOOL && input.tool_use_id) { live.secretCalls.set(input.tool_use_id, { agent: input.agent_id || null }); if (live.secretCalls.size > 50) live.secretCalls.delete(live.secretCalls.keys().next().value); }
	const file = input.tool_name === 'Read' ? input.tool_input?.file_path : input.tool_name === 'Grep' ? input.tool_input?.path : null;
	if (file && await live.mgr.isSecretFile(file, live.view.cwd, live.view)) return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `That file holds a secret ${USER_NAME} entered through a secret form, and reading it would put the value into this chat. Use it by its path instead (a program or option that reads the file, or "$(cat <path>)" inside a command whose output does not include it).` } };
	return null;
}
// the card event of a secret form; meta never holds the value, so neither does this
function clipDeep(v, depth = 0) {
	if (typeof v === 'string') return clip(v);
	if (Array.isArray(v)) return depth > 4 ? '[…]' : v.slice(0, 200).map((x) => clipDeep(x, depth + 1));
	if (v && typeof v === 'object') { if (depth > 4) return '{…}'; const o = {}; for (const [k, x] of Object.entries(v)) o[k] = clipDeep(x, depth + 1); return o; }
	return v;
}

// A View nothing is using: no process, no page, no voice listener, nothing queued, and nothing starting, waking, moving, waiting for
// a process to exit or for an answer to a question card. sweep() only lets go of these, and view() only rebuilds the log of these.
// (architecture review, 2026-11-25: sweep used to evict a View that still had voice taps, or one it had just put to sleep)
export function evictable(v) {
	return !v.live && !v.subs.size && v.taps.size <= (v.awayTap ? 1 : 0) && !v.queued.length && !v.starting && !v.waking && !v.moving && !v.closing && !v.askWaits?.size;
}
// a queue item as the chat's meta keeps it: text and attachment references (the bytes are already on disk); again: lib/msg-delivery.mjs
const itemOut = (q) => ({ id: q.id, text: q.text, reason: q.reason, at: q.at, ...(q.hidden ? { hidden: true } : {}), ...(q.system ? { system: true } : {}), ...(q.via ? { via: q.via } : {}), ...(q.src ? { src: q.src, ...(q.srcChats ? { srcChats: q.srcChats } : {}) } : {}), ...(q.qt ? { qt: q.qt } : {}), ...(q.again ? { again: q.again } : {}), images: q.images.map((i) => ({ mediaType: i.mediaType, url: i.url })), files: q.files.map((f) => ({ name: f.name, mediaType: f.mediaType, url: f.url, path: f.path, pages: f.pages })) });
export class View {
	constructor(mgr, id, cwd, account = DEFAULT_ACCOUNT, machine = 'local') {
		this.mgr = mgr; this.id = id; this.cwd = cwd; this.account = account; this.machine = machine || 'local'; // machine: lib/machine.mjs
		this.epoch = randomUUID().slice(0, 8); // changes whenever the log is rebuilt; tells clients to start over
		this.events = []; this.seq = 0; this.floor = 0;
		this.subs = new Set(); this.live = null; this.loaded = false; this.loading = null;
		this.partial = null; // in-flight streamed text, not part of the log
		this.replayCards = new Map(); // tool_use id -> tool name, while rebuilding cards from a transcript
		this.queued = []; // "Queue for after" messages and messages waiting for a working slot
		this.taps = new Set(); // in-process listeners (voice mode): called with every event, stored or not
		this.lastTouched = Date.now();
	}
	emit(ev, { store = true } = {}) {
		ev.at = Date.now();
		// ts: when it happened, for the page's message times (Ben, 2026-11-23). Read back from disk it is the transcript's own
		// timestamp (normalize()); anything else emitted once the history is in is happening now. `at` stays the emit time (lib/viz.mjs).
		if (store && this.loaded && ev.ts == null) ev.ts = ev.at;
		if (store) {
			ev.seq = ++this.seq;
			this.events.push(ev);
			if (this.events.length > MAX_EVENTS) { this.events.splice(0, 1000); this.floor = this.events[0].seq - 1; }
		}
		for (const fn of this.taps) { try { fn(ev); } catch (e) { console.error('[tap]', e); } }
		const line = store ? `id: ${ev.seq}\ndata: ${JSON.stringify(ev)}\n\n` : `data: ${JSON.stringify(ev)}\n\n`;
		for (const res of this.subs) {
			// a phone that stopped reading (locked, no signal) must not make the server buffer without bound;
			// drop it, it reconnects with ?after= and catches up
			if (res.writableLength > 4 << 20) { this.subs.delete(res); res.destroy(); continue; }
			if (!sseWrite(res, line)) this.subs.delete(res);
		}
	}
	status() {
		const meta = this.mgr.store.session(this.id) || {};
		const live = this.live;
		return {
			id: this.id, cwd: this.cwd, account: this.account, ...(isRemote(this.machine) ? { machine: this.machine, machineName: this.mgr.machineOf(this).label, ...(this.mgr.machineOf(this).foreignAccount ? { foreignAccount: this.mgr.machineOf(this).foreignAccount } : {}) } : {}), epoch: this.epoch, awake: Boolean(live), convo: Boolean(meta.convo), meeting: Boolean(meta.meeting), mark: markOf(meta),
			state: live ? live.state() : 'asleep', ...(this.restartWanted ? { restartWanted: true } : {}), ...(meta.pr ? { pr: meta.pr } : {}), ...(meta.handedFrom ? { handedFrom: meta.handedFrom } : {}), ...(meta.sideTasks?.length ? { sideTasks: sideTasksOf(this.mgr, this.id) } : {}), // pr: a pull request linked to this chat (lib/pr-watch.mjs); handedFrom: the chat whose work it carries on (lib/handoff.mjs)
			bgTasks: live ? live.bgTasks.map((t) => ({ ...t, hasOutput: live.taskOutputs.has(t.id) })) : [],
			// everything running under this session right now: background commands/agents/monitors and foreground subagents (Ben, 2026-11-16)
			tasks: live ? live.taskList() : [],
			progress: this.bars?.size ? [...this.bars.values()].map(barOut) : [],
			mics: this.mgr.mics?.list(this.id) || [], // microphones feeding its conversation or meeting, on any device (lib/mics.mjs)
			pending: live ? [...live.pending.keys()] : [], approvals: live ? [...live.pending].filter(([, p]) => p.kind === 'permission' || p.kind === 'plan').map(([id, p]) => ({ id, kind: p.kind, danger: Boolean(p.danger) })) : [], // …the approval and plan cards among them (the page's "asking permission" chip, js/session.js)
			asks: this.mgr.openAsks(this.id), // question cards and secret forms waiting for Ben that do not hold the chat (openAsk, openSecret)
			askIds: this.mgr.openAskIds(this.id), // …the question cards among them, by id: the page folds any other card it still shows as open
			asksHeld: this.heldAsks().map(([id, w]) => ({ id, until: w.until || null })), // question cards Claude is waiting on (wait_for_answer)
			secrets: this.mgr.openSecrets(this.id), // of those, secret forms (lib/secrets.mjs)
			wakes: this.mgr.wakes ? this.mgr.wakes.forChat(this.id) : [], wakeList: this.mgr.wakes ? this.mgr.wakes.brief(this.id) : [], // wake-ups waiting for this chat (lib/wakes.mjs); wakeList with kinds, times, messages: the header's clock (js/wake-marks.js)
			desktops: this.mgr.desktops ? this.mgr.desktops.forChat(this.id) : [], // virtual desktops this chat owns (lib/desktop.mjs)
			follows: this.mgr.follows ? this.mgr.follows.list(this.id) : [], // work this chat follows or was offered to follow (lib/follows.mjs)
			queued: this.queued.map((q) => ({ id: q.id, text: q.text, images: q.images.length, files: q.files.length, reason: q.reason, now: q.now || undefined, cut: (q.cut && q.reason === UNSENT.after) || undefined })), pendingMove: pendingOf(meta.pendingMove), // pendingMove: a move waiting for the chat to go idle
			model: live?.model || meta.model || meta.ran || null, chosen: meta.model || null, effort: EFFORTS.includes(meta.effort) ? meta.effort : null, ultracode: Boolean(meta.ultracode), systemPrompt: meta.systemPrompt || '', promptKind: kindOf(meta), promptKinds: kindsOf(meta), mode: live?.mode || meta.mode || 'bypassPermissions',
			context: meta.context || null, stats: statsOf(meta), compact: compactStatus(this.mgr, this), title: meta.title || this.sdkTitle || null, archived: Boolean(meta.archived),
			notify: ['all', 'asks', 'off'].includes(meta.notify) ? meta.notify : null, muteUntil: (meta.muteUntil || 0) > Date.now() ? meta.muteUntil : null, board: meta.board || null, // the chat's bell (lib/notify.mjs)
			pins: Array.isArray(meta.pins) ? meta.pins : [], // files, links, pictures and messages pinned in this chat (lib/pins.mjs)
			hides: Array.isArray(meta.hides) ? meta.hides : [], // files, links and pictures hidden from the files pane (lib/pins.mjs)
			// what the working line needs after a reconnect: when this turn began, and the phase the CLI is in
			since: live?.turnStart || null, activity: live?.activity || null,
			payer: live && isSpare(live.payer) ? spareName(live.payer) : null, // a spare login is paying for this process (lib/spares.mjs)
			payerKind: live && isSpare(live.payer) ? this.mgr.spares.kindOf(live.payer) : null, apiSpent: meta.apiSpent > 0 ? meta.apiSpent : null, // 'oauth' (a spare login) or 'api' (an API key); US$ this chat has cost on API keys
			payerWhy: live && isSpare(live.payer) ? this.mgr.spares.reason(this.account, live.model) || null : null // why the own login is not paying ("5-hour limit until 6:50 PM"; js/apicost.js shows it)
		};
	}
	pushStatus() { this.emit({ t: 'status', status: this.status() }, { store: false }); this.mgr.pingFeed(); }
	// the cards the running claude is waiting on (wait_for_answer), card id → { live, until, resolve }
	heldAsks() { return [...(this.askWaits || new Map())].filter(([, w]) => w.live === this.live && this.live); }
	// queued messages survive a restart: text and attachment references (the bytes are already on disk)
	saveQueue() { this.mgr.store.upsertSession(this.id, { queued: this.queued.map(itemOut) }); }
	// messages sent into the running turn, kept until it reads them: a server that dies first gives them back at boot (lib/msg-delivery.mjs)
	saveInflight(live) { const list = inflightItems(live).map(({ uuid, item }) => ({ uuid, ...itemOut(item) })); if (list.length || this.mgr.store.session(this.id)?.inflight) this.mgr.store.upsertSession(this.id, { inflight: list.length ? list : undefined }); }
}

// Background work build knows of: the CLI's own list, plus anything the task events show running past the turn. A workflow
// (task_type local_workflow) arrives as a task_started with no is_backgrounded, and outlives the turn that started it (architecture review, 2026-11-25).
// Why a chat's process cannot be interrupted, or null (one place for the test that used to be written out inline): a running turn,
// a question or approval waiting for an answer, background work. `deep` counts every background task build knows of (tasksRunning);
// the plain form counts the CLI's own list only (no production caller uses it now: archive, sleep and voice archive use the deep form). `l` is the view's live process, or null.
export function busyWhy(l, { deep = false } = {}) {
	if (!l) return null;
	if (l.working) return 'working';
	if (l.pending.size) return 'waiting for an answer';
	if (deep ? tasksRunning(l) : l.bgTasks.length) return 'background tasks';
	return null;
}
export class Live {
	constructor(view, { resume, resumeAt }) {
		this.view = view; this.mgr = view.mgr; this.resumed = Boolean(resume);
		this.inbox = []; this.wake = null; this.ended = false;
		this.pending = new Map(); // reqId -> { resolve, kind }
		this.dangerReasons = new Map(); // tool_use_id -> reason, handed from the hook to canUseTool
		this.secretCalls = new Map(); // request_secret tool_use_id -> { agent }, from the hook to the tool (was it a subagent's call?)
		this.bgTasks = []; this.working = false; this.lastActivity = Date.now();
		this.taskOutputs = new Map(); this.taskCmds = new Map(); // task id -> output file, and -> { command, description } of the Bash call (lib/task-summary.mjs), learned from the tool result that started it
		this.tasks = new Map(); // task id -> { type, description, since, background, toolUseId, lastTool, summary, toolUses, tokens }: the activity panel
		this.wfLaunch = new Map(); this.wfDetail = new Map(); // Workflow tool call id -> { run, dir } from its result; task id -> per-agent detail (lib/workflow-watch.mjs, ChatManager.pollWorkflows)
		this.commands = []; this.models = [];
		this.openTools = new Map(); this.inflight = new Map(); // top-level tool_use id -> name, until its result arrives; inflight: uuid -> user event of a message sent into a running turn, until the CLI takes it in (lib/msg-delivery.mjs)
		this.turnStart = null; // when the current turn began (the working line's timer)
		this.activity = null; // the phase the CLI reports between tokens: { kind: 'requesting' | 'compacting' | 'retry' | 'hook', since, … }
		const meta = this.mgr.store.session(view.id) || {};
		this.model = noLocalThere(view, meta.model || process.env.DEFAULT_MODEL || null); // unset = Claude Code's own default; a paired machine's chat never runs a local model (lib/local-llm.mjs)
		this.mode = meta.mode || 'bypassPermissions'; // Sean, round 2: skip permissions + danger list
		// where to go back to when a plan is approved: never assume "run freely" for a session that was asking first
		this.lastNonPlan = this.mode !== 'plan' ? this.mode : meta.modeBeforePlan || 'bypassPermissions';
		this.resumedAt = resumeAt || null;

		// progress bars (Ben, 2026-11-16): every command this session starts inherits the file build watches (see ChatManager.pollProgress)
		const env = taskTools(accountEnv(view.account)), pfile = view.mgr.progressFile(view.id);
		// who pays (lib/spares.mjs): the profile's own login, or a spare's token over the same config folder (same tools)
		chatEnv(env, view.pay); this.payer = isRemote(view.machine) && view.payKey ? view.payKey : view.pay?.login || view.account; // a remote chat is its machine's account's profile chat; an account no profile uses is tracked on its own (payKey) // a spare's credential outranks everything else; no OAuth token otherwise (lib/host-chat.mjs chatEnv)
		this.local = isLocal(this.model) && startLocal(this, env, view); this.env = env; this.compact = startCompact(meta, this.mgr.compactPrefs, env); // compact: where this process compacts (lib/compaction.mjs, read once at start) // a local model: its own server, no Anthropic login (lib/local-llm.mjs). run_script's commands (lib/script.mjs) get the same env as Claude's own
		try { mkdirSync(path.dirname(pfile), { recursive: true }); writeFileSync(pfile, ''); view.progOff = 0; view.bars = new Map(); env.BUILD_PROGRESS = pfile; env.PYTHONPATH = [path.join(HOME, '.local/lib/build'), env.PYTHONPATH].filter(Boolean).join(':'); if (!String(env.PATH || '').split(':').includes(path.join(HOME, '.local/bin'))) env.PATH = `${path.join(HOME, '.local/bin')}:${env.PATH || ''}`; } catch (e) { console.error('progress file', e.message); }
		// the system prompt (lib/prompts.mjs): the segments of this kind of chat plus its own prompt, read now; promptStale() compares
		this.promptKind = kindOf(meta); this.promptConvo = Boolean(meta.convo); this.promptText = this.mgr.prompts.compose(this.promptKind, meta);
		const options = {
			cwd: view.cwd,
			env,
			...(resume ? { resume: view.id, ...(resumeAt ? { resumeSessionAt: resumeAt } : {}) } : { sessionId: view.id }),
			...(this.model ? { model: this.model } : {}),
			...(EFFORTS.includes(meta.effort) && !this.local ? { effort: meta.effort } : {}), // Ben, 2026-11-16: unset = Claude Code's own default for the model
			...(meta.ultracode || Object.keys(this.compact.settings).length ? { settings: { ...(meta.ultracode ? { ultracode: true } : {}), ...this.compact.settings } } : {}), // session-scoped flag settings: ultracode (Ben, 2026-11-17: "is there ultracode?"), the auto-compact window
			permissionMode: this.mode,
			allowDangerouslySkipPermissions: true,
			systemPrompt: { type: 'preset', preset: 'claude_code', append: this.promptText },
			settingSources: ['user', 'project', 'local'], // same CLAUDE.md, memory, skills and hooks as the terminal
			includePartialMessages: true,
			enableFileCheckpointing: true,
			agentProgressSummaries: true,
			// Readable thinking (Sean, 2026-10-23). Claude Code's default display is `omitted`: Fable 5.1 and Opus 5.5 then return
			// every thinking block empty, and the only text that ever arrives is an occasional progress note. `summarized` is the
			// same setting as `showThinkingSummaries: true` in settings.json, scoped to build; the raw chain of thought is never sent.
			thinking: { type: 'adaptive', display: 'summarized' },
			// build's own tools (Ben, 2026-11-17): run_script, Code Mode's idea for SDK sessions (lib/script.mjs)
			// buildctl (tools/build-mcp.mjs: send, list_chats, …) in EVERY chat, both profiles (Ben, 2026-11-19: "build
			// control tools should be accessible from all chats"); the concierge differs only by its prompt. Same name as the personal
			// profile's user-level entry, so a chat has one buildctl, this one, bound to build's socket and to this chat's id.
			// … plus the question-card tools (lib/asktools.mjs: wait_for_answer, cancel_question), always on and auto-allowed
			mcpServers: { build: { ...scriptServer(this, [...askTools(this), ...wakeTools(this), ...turnTools(this), ...jobTools(this), ...desktopTools(this), ...vaultTools(this), ...(this.local ? searchTools() : [])]), timeout: SERVER_TIMEOUT_MS }, ...(isRemote(view.machine) ? this.mgr.machineOf(view).buildctl(view, env, this) : onHost(view) ? hostBuildctl(view, env, this) : { buildctl: { type: 'stdio', command: 'node', args: [MCP_SCRIPT], env: { BUILD_CTL_SOCKET: process.env.BUILD_CTL_SOCKET ?? (process.env.XDG_RUNTIME_DIR ? path.join(process.env.XDG_RUNTIME_DIR, 'build-ctl.sock') : ''), CLAUDE_CODE_SESSION_ID: view.id, PUBLIC_ORIGIN, USER_NAME } } }) }, // host mode: claude on the host cannot start the container's build-mcp.mjs or reach its socket: a Windows runner that can (level 2) starts the copy beside it, over the TCP door; otherwise no buildctl (docs/features/packaging.md)
			allowedTools: [...ASK_TOOLS, ...WAKE_TOOLS, ...TURN_TOOLS, ...JOB_TOOLS, ...DESK_TOOLS, ...VAULT_TOOLS, ...(this.local ? searchTools().length ? SEARCH_TOOLS : [] : [])], ...(this.local ? LOCAL_OPTIONS : { disallowedTools: BUILD_DISALLOWED }), // local: build's own MCP servers only (+ web_search: lib/searchtool.mjs), see lib/local-llm.mjs
			canUseTool: (name, input, opts) => this.canUseTool(name, input, opts),
			hooks: { PreToolUse: preToolUse((input) => this.dangerHook(input)) },
			// own systemd scope, outside build.service's memory cap (lib/scope.mjs; Ben, 2026-11-17)
			spawnClaudeCodeProcess: this.mgr.machineOf(view).spawner(view.id, { host: onHost(view), hostCwd: resume ? view.hostCwd : undefined, pay: view.pay }), // undefined when off: the SDK's own spawn; host mode: per chat (lib/host-chat.mjs), a resume starts in the folder spelling its transcript has
			stderr: (s) => { noteStderr(this, s); if (/error|fatal/i.test(s)) console.error(`[claude ${view.id.slice(0, 8)}]`, s.trim().slice(0, 400)); }
		};
		const self = this;
		async function* input() {
			while (!self.ended) {
				while (self.inbox.length) yield self.inbox.shift();
				if (self.ended) return;
				await new Promise((r) => (self.wake = r));
			}
		}
		this.q = this.mgr.query({ prompt: input(), options });
		// `exited` settles when the claude process is really gone. Nothing may start another
		// process on this transcript before then (two writers orphan the newer messages).
		this.exited = this.pump().catch((err) => this.fail(err));
	}

	state() { return this.pending.size || this.view.heldAsks().length ? 'requires_action' : this.working ? 'running' : 'idle'; }

	// A turn is under way: the first sign of one (a send, a token, a message) starts the clock.
	began() {
		if (!this.working) { this.working = true; this.view.pushStatus(); }
		this.turnStart ||= Date.now();
	}
	// The phase shown on the working line between tokens. Sent unstored (it is of the moment) and kept on
	// `status`, so a page that connects mid-phase (reopened, reconnected) still shows it.
	setActivity(a) {
		this.activity = a;
		this.view.emit({ t: 'activity', ...(a || { kind: null }) }, { store: false });
	}

	send(content, uuid) {
		this.working = true; this.lastActivity = Date.now(); this.turnStart ||= Date.now();
		this.inbox.push({ type: 'user', uuid, message: { role: 'user', content }, parent_tool_use_id: null, session_id: '' });
		this.wake?.();
		this.view.pushStatus();
	}

	// Fires for every tool call in every permission mode. A hit becomes an 'ask',
	// which the SDK routes to canUseTool, which becomes the Approve / Deny card.
	async dangerHook(input) {
		if (input.hook_event_name !== 'PreToolUse') return {};
		const memFile = ['Read', 'Write', 'Edit', 'MultiEdit'].includes(input.tool_name) && isMemoryPath(input.tool_input?.file_path) ? input.tool_input.file_path : null;
		if (memFile) this.memLog({ kind: input.tool_name === 'Read' ? 'read' : 'write', paths: [memFile] });
		const sec = await secretHook(this, input); if (sec) return sec;
		const vlt = (await vaultHook(this, input)) || (await remoteHook(this, input)) || (await jobHook(this, input)); if (vlt) return vlt; // the secrets vault's allow / ask / deny (lib/vaulttools.mjs), incl. a remote computer's login (lib/remotetools.mjs); job_save's Approve card (lib/jobtools.mjs)
		const hit = checkDanger(input.tool_name, input.tool_input, { cwd: this.view.cwd });
		if (!hit) return {};
		this.dangerReasons.set(input.tool_use_id, hit);
		return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: hit.reason } };
	}

	// one line in the memory log (lib/memlog.mjs) for this chat
	memLog(rec) { this.mgr.memlog?.add({ session: this.view.id, cwd: this.view.cwd, account: this.view.account || null, chat: this.promptKind, ...rec }); }

	canUseTool(toolName, input, opts) {
		const reqId = randomUUID().slice(0, 8);
		if (toolName === 'AskUserQuestion' && !opts?.agentID && opts?.toolUseID) {
			const id = opts.toolUseID, questions = clipDeep(input.questions || []);
			this.mgr.openAsk(this.view, id, questions);
			this.view.emit({ t: 'question', reqId: id, questions, async: true });
			this.view.pushStatus();
			return Promise.resolve({ behavior: 'deny', message: askPostedMsg(id) });
		}
		return new Promise((resolve) => {
			const finish = (ev, result) => { if (!this.pending.delete(reqId)) return; this.view.emit({ t: 'resolved', reqId, ...ev }); this.view.pushStatus(); resolve(result); };
			if (toolName === 'ExitPlanMode') {
				this.pending.set(reqId, {
					kind: 'plan',
					answer: ({ decision, feedback }) => {
						if (decision !== 'allow') return finish({ decision: 'deny', feedback }, { behavior: 'deny', message: feedback ? `${cap(USER_NAME)} wants changes to the plan before you start: ${feedback}` : `${cap(USER_NAME)} wants to keep planning. Ask them what to change.` });
						finish({ decision: 'allow' }, { behavior: 'allow', updatedInput: input });
						// approving a plan means "go": return to the mode the session had before planning
						setTimeout(() => this.mgr.setMode(this.view, this.lastNonPlan).catch(() => {}), 50);
					},
					cancel: () => finish({ decision: 'deny', cancelled: true }, { behavior: 'deny', message: 'The plan request was cancelled.' })
				});
				this.view.emit({ t: 'plan', reqId, plan: clip(typeof input.plan === 'string' ? input.plan : '', 60_000), keys: Object.keys(input) });
				this.mgr.notice?.(this.view.id, 'ask', { text: 'a plan to approve', sub: 'plan' }); // lib/notify.mjs
			} else if (toolName === 'AskUserQuestion') {
				// `annotations[question].notes` is Claude Code's own field for a note on an answer: the CLI writes it into
				// the tool result as `"Q"="A" notes: …` and switches the wording to "read the answers carefully".
				// A note about the answers as a whole has no field of its own. Sent as a separate message it raced the
				// model (2026-09-30: Claude had already replied when it arrived, so it became a second turn), so it goes
				// into the tool result through `response`, the CLI's free-text channel, which replaces the CLI's own
				// summary: the answers are laid out the way the CLI lays them out, then the note (see answersText).
				this.pending.set(reqId, { kind: 'question', answer: ({ answers, notes, note, decline }) => {
					if (decline) { const why = typeof note === 'string' ? note.trim().slice(0, 4000) : ''; return finish({ cancelled: true, declined: true, ...(why ? { note: why } : {}) }, { behavior: 'deny', message: `${cap(USER_NAME)} declined to answer${why ? `, saying: ${why}` : ''}. Do not ask the same questions again; carry on without the answers if you can, or say what you would need and stop.` }); }
					const annotations = {}; for (const [q, n] of Object.entries(notes || {})) if (typeof n === 'string' && n.trim()) annotations[q] = { notes: n.trim().slice(0, 4000) };
					const hasNotes = Object.keys(annotations).length > 0;
					const overall = typeof note === 'string' ? note.trim().slice(0, 4000) : '';
					const response = overall ? `${answersText(input.questions, answers, annotations)}. About the answers as a whole: ${overall}. Read the answers and the note carefully: they may ask for changes or that you not proceed. Follow what they say.` : null;
					finish({ answers, ...(hasNotes ? { notes: Object.fromEntries(Object.entries(annotations).map(([q, a]) => [q, a.notes])) } : {}), ...(overall ? { note: overall } : {}) },
						{ behavior: 'allow', updatedInput: { ...input, answers, ...(hasNotes ? { annotations } : {}), ...(response ? { response } : {}) } });
				}, cancel: () => finish({ cancelled: true }, { behavior: 'deny', message: 'The question was dismissed without an answer.' }) });
				this.view.emit({ t: 'question', reqId, questions: clipDeep(input.questions || []) });
				this.mgr.notice?.(this.view.id, 'ask', { text: input.questions?.[0]?.question || input.questions?.[0]?.header || '', sub: 'question', questions: input.questions, reqId, events: this.view.events });
			} else {
				const danger = this.dangerReasons.get(opts.toolUseID); this.dangerReasons.delete(opts.toolUseID);
				// the SDK's suggestions also carry addDirectories and setMode:acceptEdits. Only the rule is what "always allow this" means.
				const rules = (opts.suggestions || []).filter((u) => u.type === 'addRules');
				this.pending.set(reqId, { kind: 'permission', danger: Boolean(danger) && (!danger.vault || danger.high), vault: Boolean(danger?.vault), ...(danger?.stage2 ? { stage2: true, toolUseId: opts.toolUseID } : {}), answer: ({ decision, always }) => finish({ decision }, decision === 'allow' ? { behavior: 'allow', updatedInput: input, ...(always && rules.length ? { updatedPermissions: rules } : {}) } : { behavior: 'deny', message: `${cap(USER_NAME)} tapped Deny. Do not retry this; ask them what they want instead.` }), cancel: () => finish({ decision: 'deny', cancelled: true }, { behavior: 'deny', message: 'The request was cancelled.' }) });
				const check = permCheckOn(); // the independent analysis (lib/permcheck.mjs): filled in beside the card, never holding it up
				this.view.emit({ t: 'permission', reqId, tool: toolName, input: clipDeep(input), toolUseId: opts.toolUseID, danger: danger || null, canAlways: rules.length > 0 && !danger, ...(check ? { analysis: 'pending' } : {}) });
				if (danger) this.mgr.onDanger?.(this.view, { reqId, reason: danger.reason });
				this.mgr.notice?.(this.view.id, 'ask', { text: danger?.reason ? `OK to run: ${danger.reason}` : `OK to use ${toolName}`, sub: 'approval', danger: Boolean(danger) });
				if (check) this.permAnalysis(reqId, { tool: toolName, input, cwd: this.view.cwd, said: lastSaid(this.view.events), danger: danger?.reason });
			}
			opts.signal?.addEventListener('abort', () => this.pending.get(reqId)?.cancel());
			this.view.pushStatus();
		});
	}

	// one Haiku call per approval card; its answer (or why there is none) becomes a `permission_analysis` event for that card
	permAnalysis(reqId, req) {
		(this.mgr.analyzePermission || analyzePermission)(req, { env: this.env })
			.then((analysis) => this.view.emit({ t: 'permission_analysis', reqId, analysis }))
			.catch((e) => { console.error('[permcheck]', e.message); this.view.emit({ t: 'permission_analysis', reqId, error: 'Analysis unavailable' }); });
	}

	respond(reqId, payload) {
		const p = this.pending.get(reqId);
		if (!p) return false;
		p.answer(payload);
		return true;
	}

	async pump() {
		const v = this.view;
		for await (const m of this.q) {
			this.spoke = true; // see fail(): messages sent before the process ever answered are given back if it dies at birth
			if (v.live !== this) continue; // put to sleep or replaced: whatever it still says is not for the screen
			this.lastActivity = Date.now();
			const sub = m.type + (m.subtype ? ':' + m.subtype : '');
			if (m.type === 'stream_event') {
				const e = m.event;
				if (m.parent_tool_use_id) {
					// a subagent's own words, for the live view of its step (Sean, 2026-10-22); its thinking stays out (only a pace, below)
					if (e?.type === 'content_block_delta' && e.delta?.type === 'text_delta' && e.delta.text) v.emit({ t: 'delta', kind: 'text', text: e.delta.text, parent: m.parent_tool_use_id }, { store: false }); else subThinkPace(this, v, m.parent_tool_use_id, e); // its thinking: a character count only (lib/sub-think.mjs)
					continue;
				}
				this.began();
				if (this.activity && this.activity.kind !== 'compacting') this.setActivity(null); // the response is coming: no longer waiting, retrying or in a hook
				// A thinking block opening is the only sign of thinking there is for a while: under `display: summarized`
				// the API is silent until the block ends, then sends the token frames and the summary in one burst
				// (Opus 5.5, traced 2026-10-23: 2.3 s of nothing, then sixteen frames and the text within 10 ms).
				if (e?.type === 'content_block_start' && e.content_block?.type === 'thinking') {
					v.partial ||= { text: '', thinking: '', tokens: 0, since: Date.now() };
					v.partial.thought = true;
					v.emit({ t: 'thinking_tokens', tokens: v.partial.tokens }, { store: false });
				}
				if (e?.type === 'content_block_delta' && (e.delta?.type === 'text_delta' || e.delta?.type === 'thinking_delta')) {
					const kind = e.delta.type === 'text_delta' ? 'text' : 'thinking';
					const piece = e.delta.text ?? e.delta.thinking ?? '';
					v.partial ||= { text: '', thinking: '', tokens: 0, since: Date.now() };
					// redacted thinking streams empty thinking_delta pings: they mark the block, they are not text
					if (kind === 'thinking') v.partial.thought = true;
					if (piece) { v.partial[kind] += piece; v.emit({ t: 'delta', kind, text: piece }, { store: false }); }
					else if (kind === 'thinking') v.emit({ t: 'thinking_tokens', tokens: v.partial.tokens }, { store: false });
				}
			} else if (m.type === 'assistant' || m.type === 'user') {
				// A model switch on an idle session makes the CLI echo "<local-command-stdout>Set model to …" as a user
				// message with no result after it. That is not a turn starting: until 2026-09-24 it left the session
				// on "working" (no rewind, no sleep) until the next real reply.
				if (!localEcho(m)) this.began();
				if (m.type === 'assistant' && !m.parent_tool_use_id && m.error === 'rate_limit') { this.limitHit = true; this.retryAfter = retryAfterOf(m); } // refused for a usage limit (or a 429 after Claude Code's retries): see the result below
				// a spare whose token or key was refused, or an API key out of credit: set aside, and the turn moves on like a limit
				if (m.type === 'assistant' && !m.parent_tool_use_id && isSpare(this.payer) && !this.spareBroke) this.spareBroke = refusalOf(m);
				const part = m.type === 'assistant' && !m.parent_tool_use_id ? v.partial : null;
				if (part) v.partial = null;
				// the new branch now exists on disk, so the rewind point has done its job
				if (m.type === 'assistant' && this.resumedAt) { this.resumedAt = null; this.mgr.store.upsertSession(v.id, { resumeAt: null }); }
				const events = normalize(m, v, { live: true });
				// A thinking block that just ended: how long it took and the token estimate ride on it, so the record
				// reads the same after a reload as it did live. Redacted thinking (no text) is kept too when it was seen
				// happening; normalize drops it from disk rebuilds, where nothing is known about it.
				if (part?.thought) {
					const meta = { took: Date.now() - part.since, tokens: part.tokens || 0 };
					const thought = events.find((e) => e.t === 'assistant' && e.blocks.some((b) => b.type === 'thinking'));
					if (thought) { for (const b of thought.blocks) if (b.type === 'thinking') Object.assign(b, meta); }
					else if ((m.message?.content || []).some((b) => b.type === 'thinking')) {
						const empty = { type: 'thinking', text: '', ...meta };
						const first = events.find((e) => e.t === 'assistant');
						if (first) first.blocks.unshift(empty); else events.unshift({ t: 'assistant', uuid: m.uuid, mid: m.message?.id, parent: null, blocks: [empty] });
					}
				}
				for (const ev of events) {
					// which top-level tools are still running (a foreground subagent among them decides what thinking_tokens mean)
					if (ev.t === 'assistant' && !ev.parent) for (const b of ev.blocks) if (b.type === 'tool_use') this.openTools.set(b.id, b.name);
					if (ev.t === 'tool_result' && !ev.parent) this.openTools.delete(ev.id);
					if (ev.t === 'tool_result' && !ev.parent && /Run ID:|Transcript dir:/.test(ev.text || '')) { const l = parseLaunch(ev.text); if (l) this.wfLaunch.set(ev.id, l); }
					if (ev.t === 'tool_result') { const hit = /background with ID: (\w+)\.[\s\S]*?written to: (\/\S+?\.output)/.exec(ev.text || ''); if (hit) { this.taskOutputs.set(hit[1], hit[2]); const c = findToolInput(v.events, ev.id); if (c) this.taskCmds.set(hit[1], c); v.pushStatus(); } }
					v.emit(ev);
				}
			} else if (m.type === 'command_lifecycle') { onLifecycle(this, m); } else if (m.type === 'result') { if (settleSent(this, m)) continue; // a missing transcript starts fresh, a failed container login goes to the host (lib/fresh-start.mjs). command_lifecycle: a message sent into the running turn was taken in, or cancelled (lib/msg-delivery.mjs)
				this.working = false; v.partial = null; this.turnStart = null; clearSubThink(this);
				// a foreground subagent cannot outlive the turn that started it
				let gone = false; for (const [id, x] of this.tasks) if (!x.background) { this.dropTask(id); gone = true; }
				if (gone) v.pushStatus();
				if (this.activity) this.setActivity(null);
				// errors[] minus the CLI's own diagnostics and the interruption Stop already reports
				const errors = (Array.isArray(m.errors) ? m.errors : []).filter((e) => typeof e === 'string' && e.trim() && !/^\[(ede_diagnostic|session_crash)\]/.test(e) && !/interrupted/i.test(e)).map((e) => clip(e, 1000));
				const preempted = this.preempted; this.preempted = false;
				v.emit({ t: 'result', ...(preempted ? { preempted: true } : {}), subtype: m.subtype, isError: Boolean(m.is_error), durationMs: m.duration_ms, turns: m.num_turns, cost: m.total_cost_usd, errors: errors.length ? errors : undefined, text: m.is_error ? clip(String(m.result || ''), 2000) : undefined }); onResult(this, m); for (const q of v.queued) delete q.cut; // messages sent into this turn that it never took in go out as the next turn; the turn a preempt was cutting is over
				// the turn was refused for a usage limit: carry on with a spare login (ChatManager.failover; not awaited here, it ends this process)
				const SP = this.mgr.spares, broke = this.spareBroke; this.spareBroke = null;
				noteTurn(this.mgr.store, v.id, m.duration_ms); SP.spend(this.payer, this.costDelta(m.total_cost_usd), this.mgr.store, v.id); // API keys: what this turn cost, and this chat's share (apiSpent)
				if (broke) SP.markBad(this.payer, broke.ms, broke.why);
				else if (this.limitHit && isSpare(this.payer) && !SP.limitedFor(this.payer, this.model)) SP.markBad(this.payer, Math.max(60_000, this.retryAfter || 5 * 60_000), 'rate_limit'); // an API key's own rate limit (429), after Claude Code's retries: its retry-after, else 5 minutes
				// out: the whole login, or only this chat's model's own cap on it (Fable's weekly cap: lib/spares.mjs limitScope). A 429 on the
				// own login with no usage-limit refusal behind it is neither: the turn just ends with the error, no failover, no API
				if (this.limitHit) this.mgr.refreshUsage?.(this.payer); const limited = (this.limitHit || broke) && SP.limitedFor(this.payer, this.model); this.limitHit = false; this.retryAfter = 0; // refreshUsage: the profile's bar asks the plan again (a refusal without a rate_limit_event)
				if (limited) { this.switching = true; setTimeout(() => this.mgr.failover(v, this).catch((e) => console.error('failover', e)), 0); continue; }
				v.tried = null; if (!m.is_error) dropLimitWakes(this.mgr.wakes, v.id); // running again: no limit wake needed (lib/spares.mjs)
				// lib/notify.mjs: an error result is a failure (not a Stop he pressed: that is `interrupted`, filtered above, or preempted)
				try {
					if (m.is_error && !preempted && m.subtype !== 'error_during_execution') this.mgr.notice?.(v.id, 'failed', { text: errors[0] || String(m.result || ''), events: v.events });
					else if (!m.is_error) this.mgr.notice?.(v.id, 'done', { text: replyHead(v), events: v.events, durationMs: m.duration_ms ?? null });
				} catch (e) { console.error('[notify] turn end', e?.message || e); } // never in the way of afterTurn()
				await this.afterTurn();
			} else if (sub === 'system:init') {
				this.inited = true; this.authErr = false; const fallback = this.mgr.store.session(v.id)?.modeBeforePlan || 'bypassPermissions';
				if (m.permissionMode !== this.mode && this.mode !== fallback) {
					const wanted = this.mode; const back = fallback;
					v.emit({ t: 'note', text: `"${wanted}" mode is not available with this model. Back to ${back === 'bypassPermissions' ? 'running freely (vault and secret-form uses still ask)' : back}.` });
					this.q.setPermissionMode(back).then(() => { this.mode = back; this.mgr.store.upsertSession(v.id, { mode: back }); v.pushStatus(); }).catch(() => {});
				}
				this.model = m.model; this.mode = m.permissionMode; this.commands = m.slash_commands || []; this.mgr.commands.learn(v, this.commands, () => this.q.supportedCommands?.(), m.skills);
				if (this.mode !== 'plan') this.lastNonPlan = this.mode;
				v.emit({ t: 'init', model: m.model, mode: m.permissionMode, cwd: m.cwd, commands: this.commands, version: m.claude_code_version });
				// Tools & connectors (lib/tools.mjs): what this chat's MCP servers and connectors really did, once, after they had time to connect
				if (!this.mcpNoted && this.mgr.onMcpStatus) { this.mcpNoted = true; setTimeout(() => { if (v.live !== this || this.ended) return; Promise.all([this.q.mcpServerStatus(), Promise.resolve(this.q.getContextUsage?.({ detail: 'summary' })).catch(() => null)]).then(([list, usage]) => this.mgr.onMcpStatus(v.account, list, { from: v.id, cwd: v.cwd, usage, machine: v.machine }), () => {}); }, 12_000).unref?.(); }
				if (!this.local) this.q.supportedModels().then((list) => { this.models = list; this.mgr.setModels(list); v.emit({ t: 'models', models: this.mgr.models }, { store: false }); }).catch(() => {});
			} else if (sub === 'system:background_tasks_changed') {
				this.bgTasks = (m.tasks || []).filter((t) => !t.ambient).map((t) => ({ id: t.task_id, type: t.task_type, description: t.description }));
				// the background list is the CLI's own word: add what we missed the start of, drop background ones it no longer has
				const ids = new Set(this.bgTasks.map((t) => t.id));
				for (const t of this.bgTasks) { const x = this.tasks.get(t.id); if (x) Object.assign(x, { background: true, type: x.type || t.type, description: t.description || x.description }); else this.tasks.set(t.id, { id: t.id, type: t.type, description: t.description, since: Date.now(), background: true }); }
				for (const [id, x] of this.tasks) if (x.background && !ids.has(id) && x.type !== 'local_workflow') this.dropTask(id); // a workflow is ended by its own task events, whether or not the CLI lists it (architecture review, 2026-11-25)
				v.pushStatus();
			} else if (sub === 'system:task_started' || sub === 'system:task_notification' || sub === 'system:task_updated') {
				this.trackTask(m);
				v.emit({ t: 'task', kind: m.subtype, taskId: m.task_id, toolUseId: m.tool_use_id, description: m.description, taskType: m.task_type, status: m.status || m.patch?.status, summary: clip(m.summary, 2000), background: m.is_backgrounded });
			} else if (sub === 'system:task_progress') {
				this.trackTask(m);
				v.emit({ t: 'task', kind: 'task_progress', taskId: m.task_id, toolUseId: m.tool_use_id, description: m.description, summary: clip(m.summary, 600), lastTool: m.last_tool_name }, { store: false });
			} else if (sub === 'system:compact_boundary') {
				onBoundary(this, m.compact_metadata); // the row with its sizes, the compaction log, the loop guard (lib/compaction.mjs)
			} else if (sub === 'system:status') {
				// Claude can change mode on its own (EnterPlanMode). Follow it, and remember where it came from.
				if (m.permissionMode && m.permissionMode !== this.mode) {
					if (m.permissionMode === 'plan') this.mgr.store.upsertSession(v.id, { modeBeforePlan: this.lastNonPlan });
					else this.lastNonPlan = m.permissionMode;
					this.mode = m.permissionMode; this.mgr.store.upsertSession(v.id, { mode: this.mode }); v.pushStatus();
				}
				// 'requesting' = waiting on the API for the first token, 'compacting' = /compact or auto-compact under way.
				// The CLI never sends a null status when the response starts: the first token clears it (above).
				if (m.compact_result === 'failed') v.emit({ t: 'note', text: `Compacting the conversation failed${m.compact_error ? ': ' + clip(String(m.compact_error), 300) : ''}.`, bad: true });
				if (m.status) this.setActivity({ kind: m.status, since: Date.now() });
				else if (this.activity) this.setActivity(null);
			} else if (sub === 'system:api_retry') {
				// Without this a stalled API call reads as "Working" for minutes. The CLI retries on its own; this only says so.
				this.setActivity({ kind: 'retry', since: Date.now(), attempt: m.attempt, max: m.max_retries, delayMs: m.retry_delay_ms, status: m.error_status ?? null, error: typeof m.error === 'string' ? m.error : '' });
			} else if (sub === 'system:hook_started') {
				this.setActivity({ kind: 'hook', since: Date.now(), name: String(m.hook_name || m.hook_event || 'hook'), event: m.hook_event });
			} else if (sub === 'system:hook_response') {
				if (this.activity?.kind === 'hook') this.setActivity(null);
			} else if (sub === 'system:thinking_tokens') {
				// The token estimate behind the thinking step, and while the model thinks the ONLY sign of it: under
				// `display: summarized` the summary text streams at the end of the block, and there are no pings before it
				// (Opus 5.5, watched on screenshots 2026-10-23: six seconds of "Working" with the step missing when these were
				// gated on a ping). The frame carries no parent id and a subagent's thinking arrives on it too, so it is
				// ignored while a foreground subagent runs: then the main model is waiting on a tool and cannot be thinking.
				const subagentRunning = [...this.openTools.values()].some((n) => n === 'Task' || n === 'Agent');
				if (!subagentRunning) {
					this.began();
					if (this.activity && this.activity.kind !== 'compacting') this.setActivity(null);
					v.partial ||= { text: '', thinking: '', tokens: 0, since: Date.now() };
					v.partial.tokens = m.estimated_tokens; v.partial.thought = true;
					v.emit({ t: 'thinking_tokens', tokens: m.estimated_tokens }, { store: false });
				}
			} else if (sub === 'system:informational') {
				// hook feedback ("<hook> says: …"), slash-command output, settings warnings. 'info' is transcript-only in the CLI too.
				if (m.level !== 'info' && m.content) v.emit({ t: 'note', text: clip(String(m.content), 4000), bad: m.level === 'warning', pre: /\n/.test(String(m.content)) });
			} else if (sub === 'system:notification') {
				// the CLI's own banners: a model refused by policy, fast-mode credits, a stop hook cap, stream-json warnings.
				// Compaction failures come through `status` as well, so that key is left to it.
				const loud = m.priority === 'high' || m.priority === 'immediate' || m.color === 'error' || m.color === 'warning';
				if (loud && m.text && m.key !== 'error-compacting-conversation') v.emit({ t: 'note', text: clip(String(m.text), 2000), bad: m.color === 'error' || m.color === 'warning' });
			} else if (sub === 'system:model_refusal_fallback' || sub === 'system:model_refusal_no_fallback') {
				// The model's safety system declined (stop_reason refusal). Never seen in Sean's transcripts (0 of 6,551 replies,
				// 2026-10-23); without this a declined turn would just end with nothing on the page.
				const name = (id) => String(id || 'The model').replace(/^claude-/, '').replace(/-\d{8}$/, '');
				const why = [m.api_refusal_category ? `category ${m.api_refusal_category}` : '', m.api_refusal_explanation ? String(m.api_refusal_explanation) : ''].filter(Boolean).join(': ');
				const retried = sub === 'system:model_refusal_fallback';
				const text = retried
					? `${name(m.original_model)} declined this request${why ? ` (${why})` : ''}. Retried on ${name(m.fallback_model)}${m.scope === 'local' ? ' for that step only' : ', which this session uses from here on'}.`
					: `${name(m.original_model)} declined this request${why ? ` (${why})` : ''}. It was not retried on another model.${m.content ? ' ' + clip(String(m.content), 1000) : ''}`;
				v.emit({ t: 'note', text, bad: true });
				if (retried && m.scope !== 'local' && m.fallback_model) { this.model = m.fallback_model; v.pushStatus(); }
			} else if (sub === 'system:memory_recall') {
				// Memories Claude Code pulled into the turn. 'select' entries carry no body (the CLI lazy-loads them), so read
				// the file here: it is small and Claude has it in context already. Never seen live yet (no recall message
				// arrived for a seeded memory dir on 0.3.285), handled on the SDK's word.
				const memories = (m.memories || []).slice(0, 40).map((x) => {
					let content = typeof x.content === 'string' ? x.content : null;
					if (content == null && x.scope === 'personal' && typeof x.path === 'string' && x.path.startsWith('/')) { try { content = readFileSync(x.path, 'utf8'); } catch {} }
					return { path: String(x.path || ''), scope: x.scope, name: memoryName(String(x.path || '')), content: clip(content || '', 8000) };
				});
				if (memories.length) { v.emit({ t: 'memory', mode: m.mode, memories }); this.memLog({ kind: 'recall', mode: m.mode || null, paths: memories.map((x) => x.path) }); }
			} else if (sub === 'system:local_command_output') {
				v.emit({ t: 'note', text: clip(String(m.content || ''), 6000), pre: true });
			} else if (m.type === 'tool_progress') {
				v.emit({ t: 'progress', toolUseId: m.tool_use_id, tool: m.tool_name, seconds: m.elapsed_time_seconds, parent: m.parent_tool_use_id || null }, { store: false });
			} else if (m.type === 'rate_limit_event') {
				// one of these comes with every API call: say something only when the state changes, not every call of a warning
				const info = m.rate_limit_info || {};
				this.mgr.spares.note(this.payer, info, this.model); // which login (or which model's own cap on it) is limited until when, for choosing who pays next
				const key = `${info.status || ''}|${info.rateLimitType || ''}|${info.resetsAt || ''}`, moved = key !== this.rateKey; this.mgr.pushUsage?.(this.payer, { force: moved }); if (moved && info.status === 'rejected') this.mgr.refreshUsage?.(this.payer); // the profile's usage bar follows the event (lib/usage-live.mjs): at once on a change, else at most once a minute
				if (moved) {
					this.rateKey = key;
					const windowName = { five_hour: ' for the 5-hour window', seven_day: ' for the week', seven_day_opus: ' for Opus this week', seven_day_sonnet: ' for Sonnet this week' }[info.rateLimitType] ?? (info.rateLimitType ? ` (${String(info.rateLimitType).replace(/_/g, ' ')})` : '');
					const resetMs = Number(info.resetsAt) * 1000 || 0, resets = resetMs ? `, resets ${fmtAt(resetMs, 'near')}` : ''; // the page shows it in its own zone (lib/local-times.mjs)
					const on = isSpare(this.payer) ? ` on the ${spareLabel(this.mgr.spares, this.payer)}` : '';
					if (info.status === 'allowed_warning') v.emit(noteWithTimes(`Close to the usage limit${on}${windowName}${resets}.`, [[resetMs, 'near']]));
					else if (info.status === 'rejected') v.emit(noteWithTimes(`Usage limit reached${on}${windowName}${resets}.`, [[resetMs, 'near']], { bad: true }));
				}
			}
		}
		this.closed('ended');
	}

	// What must happen the moment a turn ends comes first (status, the queue, the slots); the context figures and the name sync
	// (SDK calls queued behind inAccount, a NAS stall can hold them) follow detached, not awaited by the pump.
	// (architecture review, 2026-11-25)
	async afterTurn() {
		const v = this.view;
		this.mgr.store.upsertSession(v.id, { lastResultAt: Date.now(), preview: lastText(v) });
		v.pushStatus(); this.mgr.meeting?.fire('turn', v.id); // the minutes keeper looks for edits to its source (lib/meeting-minutes.mjs)
		// a move asked for during the turn (move_chat): once the process has gone, not from inside its own message loop; the move drains
		// not busyWhy(): `working` is already false at the end of a turn, so only background work and pending questions are asked
		if (this.mgr.store.session(v.id)?.pendingMove && !tasksRunning(this) && !this.pending.size) setTimeout(() => this.mgr.settleMove(v), 0);
		else if (!restartAfterTurn(this.mgr, v, busyWhy)) this.mgr.drain(v); // "Queue": hand over the next held message now that the turn is done
		this.mgr.releaseSlots();
		this.syncAfterTurn().catch((e) => console.error('afterTurn sync', v.id.slice(0, 8), e?.message || e));
	}
	async syncAfterTurn() {
		const v = this.view;
		try {
			const ctx = await this.q.getContextUsage();
			const context = { used: ctx.totalTokens, max: ctx.maxTokens, percent: Math.round(ctx.percentage), threshold: ctx.autoCompactThreshold ?? null, auto: ctx.isAutoCompactEnabled !== false, for: this.compact?.key ?? null, // threshold: where the CLI compacts; for: the setting it was measured on (lib/compaction.mjs, js/activity.js ctxFor)
				// the /context breakdown for the sheet's expandable view (Ben, 2026-11-16): categories, plus the biggest memory files and MCP tools
				categories: (ctx.categories || []).filter((c) => c.tokens > 0).map((c) => ({ id: c.id || null, name: c.name, tokens: c.tokens, kind: c.kind })),
				memory: (ctx.memoryFiles || []).slice().sort((a, b) => b.tokens - a.tokens).slice(0, 8).map((f) => ({ path: f.path, tokens: f.tokens })),
				mcp: (ctx.mcpTools || []).filter((t) => t.isLoaded !== false).sort((a, b) => b.tokens - a.tokens).slice(0, 8).map((t) => ({ name: t.name, server: t.serverName, tokens: t.tokens })) };
			this.mgr.store.upsertSession(v.id, { context, ran: this.model }); // `ran`, never `model`: that slot is Sean's pick from the sheet alone
		} catch {}
		try {
			const info = await this.mgr.sdk(v, (o) => getSessionInfo(v.id, o));
			const meta = this.mgr.store.session(v.id) || {};
			const title = info?.customTitle || info?.summary;
			// the live CLI keeps writing its own ai-title; a name Sean chose wins, here and in the transcript
			// Ben, 2026-11-16: build's rename and Claude Code's /rename are one name. The transcript's title wins: a different one
			// there means it was renamed in Claude Code since, so adopt it; ours is only written when the transcript has none yet
			// (getSessionInfo's customTitle is also Claude Code's auto title, so only a custom-title line counts as a rename)
			const named = userTitle(transcriptPath(v.id, v.cwd, v.account));
			if (meta.titleByUser) {
				if (!named && meta.title) await this.mgr.sdk(v, (o) => renameSession(v.id, meta.title, o)).catch(() => {});
				else if (named && named !== meta.title) this.mgr.store.upsertSession(v.id, { title: named, titleAuto: false });
			} else if (named) this.mgr.store.upsertSession(v.id, { title: named, titleByUser: true, titleAuto: false });
			else if (title && !isAppSession(v.id)) this.mgr.store.upsertSession(v.id, { title }); // app sessions: summary is just the last prompt
		} catch {}
		v.pushStatus(); try { retitleOnce(this.mgr, v, { envFor: accountEnv, home: HOME, fileOf: () => transcriptFileOf(this.mgr, v) }); } catch {} // the one automatic short title (lib/shorttitle.mjs), fire and forget
	}

	// Stop means stop: anything queued for "after" stays on screen, unsent, until Sean sends or removes it
	async interrupt() {
		const v = this.view;
		if (v.queued.length) { for (const q of v.queued) q.reason = 'held'; v.saveQueue(); v.pushStatus(); }
		holdInflight(this); // and what it sent into the turn: if the process ends before reading it, it comes back as a chip, not by itself
		try { await this.q.interrupt(); } catch {}
	}

	// Safe to sleep only when nothing is happening AND nothing is running in the
	// background: the spike showed background tasks are killed with the process.
	/* ----- the activity panel: tasks and subagents (Ben, 2026-11-16) ----- */
	trackTask(m) {
		const id = m.task_id; if (!id || m.ambient) return;
		const x = this.tasks.get(id);
		if (m.subtype === 'task_started') {
			this.tasks.set(id, { id, type: m.task_type || (m.subagent_type ? 'local_agent' : null), description: m.description || m.workflow_name || null, agent: m.subagent_type || null, workflow: m.workflow_name || null,
				since: Date.now(), background: Boolean(m.is_backgrounded) || m.task_type === 'local_workflow', toolUseId: m.tool_use_id || null, depth: m.spawn_depth || 0, lastTool: null, summary: null, toolUses: 0, tokens: 0 });
		} else if (m.subtype === 'task_progress') {
			if (!x) return;
			Object.assign(x, { lastTool: m.last_tool_name || x.lastTool, summary: m.summary ? clip(m.summary, 300) : x.summary, toolUses: m.usage?.tool_uses ?? x.toolUses, tokens: m.usage?.total_tokens ?? x.tokens });
			if (m.usage?.duration_ms) x.since = Math.min(x.since, Date.now() - m.usage.duration_ms);
			this.pushStatusSoon(); return;
		} else if (m.subtype === 'task_updated') {
			if (!x) return;
			const st = m.patch?.status;
			if (st && !['pending', 'running', 'paused'].includes(st)) this.dropTask(id);
			else { if (m.patch?.description) x.description = m.patch.description; if (m.patch?.is_backgrounded != null) x.background = m.patch.is_backgrounded; if (st) x.status = st; }
		} else if (m.subtype === 'task_notification') this.dropTask(id);
		this.view.pushStatus();
	}
	dropTask(id) { const x = this.tasks.get(id); this.tasks.delete(id); if (x?.toolUseId) this.wfLaunch.delete(x.toolUseId); } // an ended task's captured workflow launch goes with it
	taskList() { return [...this.tasks.values()].map((t) => ({ ...t, ...(t.type === 'local_workflow' ? { workflow: this.wfDetail.get(t.id) || undefined } : {}), hasOutput: this.taskOutputs.has(t.id) })).sort((a, b) => a.since - b.since); }
	// progress frames come several times a second while a subagent works: one status push per second at most
	pushStatusSoon() { if (this.statusTimer) return; this.statusTimer = setTimeout(() => { this.statusTimer = null; this.view.emit({ t: 'status', status: this.view.status() }, { store: false }); }, 1000); } // the open chat only: counts did not change, so the sidebar need not refetch
	// total_cost_usd is cumulative over this process's turns (SDK); spend() wants this turn's share. A new process starts again at 0.
	costDelta(total) {
		if (!(total > 0)) return 0;
		// the baseline lives in meta (costTotal), not in this process: a resumed session, a failover spare and a fork all continue from
		// the total their transcript saved (SDK), so a per-process counter would bill the chat's whole history again (architecture review, 2026-11-25)
		const st = this.mgr.store, id = this.view.id, saved = st.session(id)?.costTotal, last = saved || 0;
		st.upsertSession(id, { costTotal: total });
		// a chat from before this field has no baseline: its first result only records the total (we cannot tell how much of it
		// is this turn), else the chat's whole saved history would be charged at once
		if (saved == null) return 0;
		return total >= last ? total - last : total;
	}
	// not busyWhy(): also waits out the idle timeout and a queued message, which is a different question from "is it busy"
	canSleep(now = Date.now()) {
		return !this.working && !this.pending.size && !tasksRunning(this) && !this.view.queued.length && now - this.lastActivity >= SLEEP_AFTER_MS;
	}

	sleep(reason = 'idle') {
		if (this.ended) return this.exited;
		this.ended = true; this.wake?.();
		for (const p of this.pending.values()) p.cancel();
		const v = this.view, exited = this.exited;
		v.closing = exited; // wake() waits for this before it starts another process
		exited.finally(() => { if (v.closing === exited) v.closing = null; }); // settled: no longer pins the view in memory
		// closing stdin lets the CLI finish writing and exit by itself; close() is the backstop
		const backstop = setTimeout(() => { try { this.q.close(); } catch {} }, 2500);
		this.exited.finally(() => clearTimeout(backstop));
		this.closed(reason);
		return this.exited;
	}

	closed(reason) {
		const v = this.view; hostCtlEnd(this); // host mode: the TCP door's token ends with the process (lib/host-chat.mjs)
		if (v.live !== this) return;
		v.live = null; v.partial = null; this.ended = true; clearSubThink(this);
		v.diskSize = null; // unknown until the process has written its closing lines: no re-read on a size it changed itself
		Promise.resolve(this.exited).finally(() => setTimeout(() => { if (!v.live) v.diskSize = v.mgr.diskSize(v); }, 1500)); // its own closing lines are not an outside write
		for (const p of this.pending.values()) p.cancel(); const back = onClosed(this); // messages still in its queue were never read
		if (reason === 'error' && v.queued.length) { for (const q of v.queued) q.reason = 'held'; v.saveQueue(); }
		if (requeue(v, back, { reason, remote: isRemote(v.machine), stopping: this.mgr.stopping, resumes: !isRemote(v.machine) && Boolean(this.mgr.wakes?.waiting(v.id).some((w) => w.when?.after_restart)) })) setTimeout(() => this.mgr.drain(v), 0); // … so they go out again (lib/msg-delivery.mjs)
		if (reason !== 'idle') v.emit({ t: 'note', text: reason === 'ended' ? 'Session went to sleep.' : `Session stopped: ${reason}` }, { store: reason !== 'ended' });
		v.pushStatus();
		this.mgr.releaseSlots();
	}

	fail(err) {
		// We closed stdin ourselves (sleep, rewind, shutdown). The CLI can exit non-zero or
		// re-report an interrupted turn on the way out; none of that is news to Sean.
		if (this.ended) return this.closed('ended');
		console.error(`[session ${this.view.id.slice(0, 8)}]`, err?.message || err);
		const msg = String(err?.message || err);
		if (onFailure(this, msg)) return;
		// Ben, 2026-11-06: the session is owned by one of Claude Code's own background sessions (`claude --bg`,
		// the agents view). The CLI refuses a second process, so nothing was sent. Give the message back as
		// "Not sent" and offer to stop the background copy and continue here (ChatManager.takeover).
		const bg = /running in the background \(([0-9a-f]{6,})\)/.exec(msg);
		if (bg) { giveBack(this, bg[1]); return this.closed('error'); }
		this.view.emit({ t: 'error', text: /exited with code/.test(msg) ? `${msg}. If every session fails like this, the Claude login has probably expired: Settings, Claude account, Sign in again.` : msg });
		this.mgr.notice?.(this.view.id, 'failed', { text: msg, events: this.view.events }); // lib/notify.mjs
		this.working = false;
		this.closed('error');
	}
}

const SYNTHETIC = /^\s*<(task-notification|system-reminder|local-command|command-name|command-message|bash-)|^\[Request interrupted|^Caveat: The messages below were generated/;
const COMPACT_SUMMARY = /^This session is being continued from a previous conversation/;
// The text of an AskUserQuestion tool result, read back from disk:
//   Your questions have been answered: "Q"="A", "Q2"="B". You can now continue with these answers in mind.
//   The user answered: "Q"="A" notes: what Sean typed, "Q2"=(no option selected) notes: …. Read the answers carefully …
//   The user responded: "Q"="A" notes: …. About the answers as a whole: …. Read the answers and the note carefully: …  (ours)
// Entries are joined with ", " and a note runs to the next entry or the closing sentence.
export function parseAnswers(said) {
	const answers = {}, notes = {};
	const re = /"([^"]+)"=(?:"([^"]*)"|\(no option selected\))(?: selected preview:\n[\s\S]*?)?(?: notes: ([\s\S]*?))?(?=, "[^"]+"=|\. (?:You can now continue|Read the answers carefully|About the answers as a whole:)|$)/g;
	for (const hit of said.matchAll(re)) { answers[hit[1]] = hit[2] ?? ''; if (hit[3]) notes[hit[1]] = hit[3]; }
	const overall = said.match(/\. About the answers as a whole: ([\s\S]*?)(?:\. Read the answers and the note carefully|$)/);
	return { answers, ...(Object.keys(notes).length ? { notes } : {}), ...(overall ? { note: overall[1] } : {}) };
}
const LOCAL_ECHO = /^\s*<local-command-(stdout|stderr)>/;
// The name a memory shows under: the file's slug, or what a synthesized paragraph was distilled from.
function memoryName(p) { const syn = /^<synthesis:(.*)>$/.exec(p); if (syn) return `a summary of ${path.basename(syn[1]) || syn[1]}`; return path.basename(p).replace(/\.md$/, '') || p; }
function localEcho(m) { if (m.type !== 'user') return false; const c = m.message?.content; const text = typeof c === 'string' ? c : Array.isArray(c) ? c.filter((b) => b.type === 'text').map((b) => b.text).join('\n') : ''; return LOCAL_ECHO.test(text); }
function ownText(m) {
	if (m.type !== 'user' || m.parent_tool_use_id || m.isSynthetic || m.isMeta || m.is_meta || m.isCompactSummary) return null;
	const c = m.message?.content;
	const blocks = typeof c === 'string' ? [{ type: 'text', text: c }] : Array.isArray(c) ? c : [];
	if (blocks.some((b) => b.type === 'tool_result')) return null;
	const text = blocks.filter((b) => b.type === 'text').map((b) => stripReminders(b.text)).filter(Boolean).join('\n').trim();
	const hasImage = blocks.some((b) => b.type === 'image');
	if ((!text && !hasImage) || SYNTHETIC.test(text) || COMPACT_SUMMARY.test(text) || ASK_ANSWER.test(text)) return null;
	return text;
}

// Claude Code answers in the model's place when its login is gone: "Login expired · Please run /login",
// "Not logged in · Please run /login". Live, the message carries error: 'authentication_failed'; read back
// from disk that field is dropped, and what is left is the stand-in model name and the wording (2.1.285).
// The page turns these into a Sign in card (lib/login.mjs), since /login itself needs a terminal.
function needsLogin(m, norm) {
	if (m.parent_tool_use_id) return false;
	if (m.error === 'authentication_failed') return true;
	return m.message?.model === '<synthetic>' && norm.length === 1 && norm[0].type === 'text' && /· Please run \/login\s*$/.test(norm[0].text);
}

// One transcript message (live from the SDK or loaded from disk) -> log events.
// <task-notification> as the CLI writes it into the conversation when a background task stops: tagged lines.
export function taskNotification(text) {
	const tag = (name, max = 2000) => { const hit = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text); return hit ? clip(hit[1].trim(), max) : ''; };
	return { taskId: tag('task-id', 100), status: tag('status', 40) || 'completed', summary: tag('summary', 400), result: tag('result', 4000) };
}
export function normalize(m, view, opts) {
	const out = normalizeMsg(m, view, opts);
	const ts = !opts.live && Date.parse(m.timestamp); // a transcript line's own time (live, View.emit stamps it)
	if (ts) for (const ev of out) { ev.ts ??= ts; if (ev.t === 'compact') fillCompact(ev, view.mgr?.store?.session(view.id)?.compacts); } // a compaction's sizes, from build's own record (lib/compaction.mjs)
	return out;
}
function normalizeMsg(m, view, { live }) {
	const out = [];
	if (m.type === 'user' && m.isReplay) return out; // the CLI replaying a message the page already has
	const parent = m.parent_tool_use_id || null;
	const content = m.message?.content;
	const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : [];
	if (m.type === 'assistant') {
		const norm = [];
		const cards = [];
		for (const b of blocks) {
			if (b.type === 'text' && b.text?.trim()) norm.push({ type: 'text', text: clip(b.text, 60_000) });
			else if (b.type === 'thinking' && b.thinking?.trim()) norm.push({ type: 'thinking', text: clip(b.thinking) });
			else if (b.type === 'tool_use' && !live && !parent && (b.name === 'AskUserQuestion' || b.name === 'ExitPlanMode')) {
				// Live, these arrive as cards through canUseTool. Read back from disk there is only the
				// tool call and its result, so rebuild the card (and, below, its answer) from those.
				view.replayCards.set(b.id, b.name);
				cards.push(b.name === 'AskUserQuestion' ? { t: 'question', reqId: b.id, questions: clipDeep(b.input?.questions || []), ...(view.id && view.mgr?.store?.session(view.id)?.asks?.[b.id] ? { async: true } : {}) } : { t: 'plan', reqId: b.id, plan: clip(typeof b.input?.plan === 'string' ? b.input.plan : '', 60_000) });
			} else if (b.type === 'tool_use') {
				norm.push({ type: 'tool_use', id: b.id, name: b.name, input: clipDeep(b.input) });
				// a secret form (lib/secrets.mjs): live the tool posts the card itself; read back, it comes from meta (state included)
				const sf = !live && b.name === SECRET_TOOL && view.id && view.mgr?.secretsOf(view.id)[b.id];
				if (sf) cards.push(secretCard(b.id, sf));
			}
		}
		// Claude Code answering in the model's place (rate limit, login): an error dressed as a reply. The login one is a card;
		// the rest read as what they are, not as prose from Claude (live they carry `error`, from disk only the model name).
		const login = needsLogin(m, norm) && !(live && isSpare(view.live?.payer)); // a refused spare is set aside (failover), not a Sign in card
		const synthetic = !login && !parent && Boolean(m.error || m.message?.model === '<synthetic>');
		if (norm.length) out.push({ t: 'assistant', uuid: m.uuid, mid: m.message?.id, parent, blocks: norm, ...(login ? { needsLogin: true } : {}), ...(synthetic ? { synthetic: true } : {}) });
		out.push(...cards);
		return out;
	}
	// user-role: tool results, or text (Sean's own messages when read back from disk, synthetic notes when live)
	const texts = []; const images = []; let shareNote = false; // a shared-desktop note (lib/desk-share.mjs): its screen stays hidden with it
	for (const b of blocks) {
		if (b.type === 'tool_result') {
			const parts = typeof b.content === 'string' ? [{ type: 'text', text: b.content }] : Array.isArray(b.content) ? b.content : [];
			const card = !live && view.replayCards.get(b.tool_use_id);
			if (card) {
				view.replayCards.delete(b.tool_use_id);
				const said = parts.filter((p) => p.type === 'text').map((p) => p.text).join('\n');
				if (card === 'ExitPlanMode') out.push({ t: 'resolved', reqId: b.tool_use_id, decision: b.is_error ? 'deny' : 'allow' });
				else if (b.is_error && said.startsWith(ASK_POSTED)) {
					// a card that did not block (openAsk): its state is in meta, not in this result
					const a = view.id && view.mgr?.store?.session(view.id)?.asks?.[b.tool_use_id];
					if (a?.state === 'answered') out.push({ t: 'resolved', reqId: b.tool_use_id, answers: a.answers || {}, ...(a.notes ? { notes: a.notes } : {}), ...(a.note ? { note: a.note } : {}) });
					else if (a?.state !== 'open') out.push({ t: 'resolved', reqId: b.tool_use_id, ...askDoneEv(a) });
				}
				else if (b.is_error) out.push({ t: 'resolved', reqId: b.tool_use_id, cancelled: true });
				else out.push({ t: 'resolved', reqId: b.tool_use_id, ...parseAnswers(said) });
				continue;
			}
			out.push({ t: 'tool_result', uuid: m.uuid, id: b.tool_use_id, parent, isError: Boolean(b.is_error), text: clip(parts.filter((p) => p.type === 'text').map((p) => p.text).join('\n')), images: parts.filter((p) => p.type === 'image').length });
		} else if (b.type === 'text' && b.text && parseFollowNote(b.text)) { if (!live) out.push({ t: 'follow', items: parseFollowNote(b.text) }); } // updates on work this chat follows (lib/follows.mjs): a row, not text
		else if (b.type === 'text' && b.text) { const own = MEETING_REMINDER.test(b.text) ? '' : stripReminders(b.text); if (own) texts.push(own); else if (SHARE_NOTE.test(b.text)) shareNote = true; } // build's hidden notes (lib/reminders.mjs) are for the model only
		else if (b.type === 'image' && b.source?.type === 'base64') images.push(view.mgr.cacheImage(b.source));
	}
	const text = texts.join('\n').trim();
	if (m.isCompactSummary || COMPACT_SUMMARY.test(text)) { out.push({ t: 'compact', trigger: 'summary', text: clip(text, 30_000) }); return out; }
	if (!text && (!images.length || shareNote)) return out;
	if (parent) return out; // prompts handed to subagents: already visible as the Task input
	// Two of the CLI's own messages carry news for Sean, not just for the model (found 2026-10-23 by scanning every
	// transcript for what the synthetic drop below was hiding): a background task reporting back, and a message
	// from another Claude session (SendMessage between sessions).
	if (ASK_ANSWER.test(text)) return out; // answers to a question card: the card shows them (openAsk)
	{ const sn = SECRET_NOTE.exec(text); if (sn && view.mgr && Object.hasOwn(view.mgr.secretsOf(view.id), sn[1])) return out; } // a secret form was saved or cancelled: the card shows it (openSecret)
	const task = /^\s*<task-notification>/.test(text) ? taskNotification(text) : null;
	if (task) { out.push({ t: 'taskdone', ...task }); return out; }
	const peer = /^Another Claude session sent a message:\s*<cross-session-message([^>]*)>([\s\S]*?)<\/cross-session-message>/.exec(text);
	if (peer) { out.push({ t: 'peer', from: /from-name="([^"]*)"/.exec(peer[1])?.[1] || 'another session', text: clip(peer[2].trim(), 20_000) }); return out; }
	const synthetic = SYNTHETIC.test(text) || m.isSynthetic || m.isMeta || m.is_meta;
	if (synthetic) { if (/^\[Request interrupted/.test(text)) out.push({ t: 'note', text: 'Stopped.' }); return out; }
	// Live, our own messages are logged when Sean sends them (the SDK does not echo them),
	// so only messages read back from disk become 'user' events here.
	if (!live) { const { text: own, files } = splitAttached(text, view.mgr.dataDir); const meta = view.id && view.mgr?.store?.session(view.id), tag = injTag(meta?.inj, m.uuid, own), q = !tag.src && qtTag(meta?.qts, m.uuid, own); out.push({ t: 'user', uuid: m.uuid, text: clip(q ? q.text : own, 60_000), images, files, ...tag, ...(q ? { qt: q.qt } : {}) }); } // q: a Quick thought, his words alone (public/js/injected.js)
	return out;
}

/* ----- PDF attachments (Sean, 2026-10-20: the + button only offered images) -----
   A PDF is not sent as content: it is saved under data/uploads/<session>/ and the message ends with one
   line per file naming its path, which Claude opens with its Read tool, pages at a time. That keeps a
   long PDF out of every turn's context (a document block would sit in the transcript for good, and the
   API caps those at 100 pages anyway). The line's format is fixed because the transcript is the only
   record: reading history back from disk turns these lines into file chips again. */
/* Any file type since 2026-11-16 (Ben: "make all filetypes uploadable"): same mechanism, the line names the kind and size,
   and for something Read cannot open (a spreadsheet, an archive, audio) tells Claude to use a shell command instead. */
const ATTACHED = /^Attached file: (\S+) \(([^,;)]+)(?:, (\d+) pages?)?(?:[,;][^)]*)?\)$/;
const READABLE = /\.(pdf|txt|md|markdown|csv|tsv|json|jsonl|ya?ml|toml|ini|conf|cfg|log|xml|html?|css|js|mjs|cjs|ts|tsx|jsx|py|rb|go|rs|java|kt|c|h|cc|cpp|hpp|cs|swift|sh|bash|zsh|ps1|sql|tex|ipynb|svg|png|jpe?g|gif|webp)$/i;
const sizeWord = (n) => (n >= 1 << 20 ? `${(n / (1 << 20)).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
export function attachedLine(f) {
	if (f.mediaType === 'application/pdf' || /\.pdf$/i.test(f.path)) return `Attached file: ${f.path} (PDF${f.pages ? `, ${f.pages} page${f.pages === 1 ? '' : 's'}` : ''}; open it with the Read tool${f.pages > 10 ? ', a few pages at a time' : ''})`;
	const ext = (path.extname(f.path).slice(1) || 'file').toUpperCase();
	return `Attached file: ${f.path} (${ext} file; ${sizeWord(f.size || 0)}; ${READABLE.test(f.path) ? 'open it with the Read tool' : 'the Read tool may not open this type: inspect it with a shell command (file, unzip -l, python, ...)'})`;
}
export function splitAttached(text, dataDir) {
	const files = []; const kept = [];
	for (const line of text.split('\n')) {
		const m = ATTACHED.exec(line);
		if (!m) { kept.push(line); continue; }
		const abs = m[1]; const base = path.basename(abs);
		const under = dataDir && abs.startsWith(path.join(dataDir, 'uploads') + path.sep);
		files.push({ name: base.replace(/^[a-z0-9]+-\d+-/, ''), url: under ? '/uploads/' + path.relative(path.join(dataDir, 'uploads'), abs).split(path.sep).join('/') : null, pages: m[3] ? Number(m[3]) : null });
	}
	if (!files.length) return { text, files };
	return { text: kept.join('\n').trim(), files };
}
// what the file is saved as: the name Sean's phone gave it, reduced to what the /uploads route serves ([\w.-])
// the extension is kept (it is how Claude and the chip know the type); `pdf` forces .pdf as before
export function safeName(name, pdf = true) {
	const base = path.basename(String(name || ''));
	if (pdf) return (base.replace(/\.pdf$/i, '').replace(/[^\w.-]+/g, '-').replace(/^[.-]+|[.-]+$/g, '').slice(0, 60) || 'document') + '.pdf';
	const ext = (/\.([A-Za-z0-9]{1,10})$/.exec(base)?.[1] || '').toLowerCase();
	return (base.replace(/\.[A-Za-z0-9]{1,10}$/, '').replace(/[^\w.-]+/g, '-').replace(/^[.-]+|[.-]+$/g, '').slice(0, 60) || 'file') + (ext ? '.' + ext : '');
}
const MAX_PDF = 20 << 20;

// get_chat_summary's model calls, two at a time
let sumBusy = 0; const sumWait = [];
async function sumSlot(fn) {
	if (sumBusy >= 2) await new Promise((r) => sumWait.push(r)); // woken with the slot already handed over
	else sumBusy++;
	try { return await fn(); } finally { const next = sumWait.shift(); if (next) next(); else sumBusy--; }
}

export class ChatManager {
	constructor({ store, dataDir, warmCwd, query: queryFn, startup: startupFn, feed }) {
		this.query = queryFn || query; this.startup = startupFn || startup; // test seam: test/fake-query.mjs (architecture review, 2026-11-25)
		this.memlog = new MemLog(dataDir ? path.join(dataDir, 'memory-log.jsonl') : null); // memory reads, writes, recalls (lib/memlog.mjs)
		this.newModel = null; this.newModels = {}; this.compactPrefs = null; this.compactLog = new CompactLog(dataDir); // compactPrefs: App Settings' auto-compact points by kind (lib/compaction.mjs, set by server.mjs); // App Settings → Model for new chats: per profile (prefs.json newModels), else the older one-for-all newModel (set by server.mjs)
		this.store = store; this.dataDir = dataDir; this.hues = new HueBag(store); // a new chat's colour (lib/marks.mjs)
		this.commands = new CommandMemory(dataDir); this.prompts = new Prompts(dataDir); // the / list of a chat that is asleep (lib/commands.mjs); the system prompt segments (lib/prompts.mjs; Ben, 2026-11-19)
		this.spares = new Spares({ dataDir, usage: (a) => this.usage(a, { fresh: true }), envFor: accountEnv }); this.spares.onLimit = (login) => setImmediate(() => this.pushUsage(String(login).split('@')[0], { force: true })); // spare logins that pay when a chat's own login hits a usage limit; a limit set or cleared shows on the bar at once
		this.views = new Map(); keepMachine(this); this.local = new LocalMachine({ inAccount }); this.paired = null; this.cwdOk = new DirCache(); this.feed = feed || new Feed(); this.listCache = null; // the open pages' event streams (lib/feed.mjs)
		// SESSION_INDEX=0 goes back to the SDK's listSessions on every refresh (test/session-index-compare.mjs shows the two agree)
		// onFound: a chat with no folder in its first 64 KB was read further in the background (lib/cwd-scan.mjs)
		this.index = process.env.SESSION_INDEX === '0' ? null : new SessionIndex({ configDir: (name) => acctDir(name) || path.join(HOME, '.claude'), infoFor: (_a, id) => getSessionInfo(id), onFound: () => { this.listCache = this.listing = null; this.pingFeed(); } }); this.hostHistory = hostHistoryFrom(path.join(acctDir(DEFAULT_ACCOUNT) || path.join(HOME, '.claude'), 'projects')).start(hostHistoryConfig().scanMs); // a Windows host's Claude Code history, linked into the first profile's projects (lib/host-history.mjs; off unless configured)
		this.models = withLocal(Array.isArray(store.data.models) ? store.data.models : []); // see setModels; local rows come from the config (lib/local-llm.mjs), never the store
		// 2026-10-23: until now afterTurn wrote the model a session had run on into `model`, the slot for Sean's pick from the sheet,
		// so every session was pinned after its first turn (to Fable 5.1, the box's settings default at the time, which he never
		// chose). Once: move those into `ran` (the row's label) and leave `model` to the sheet. Sean: never pin a default model.
		if (!store.data.unpinnedAt) {
			for (const s of Object.values(store.data.sessions)) { if (s.model) { s.ran ||= s.model; delete s.model; } }
			store.data.unpinnedAt = Date.now(); store.saveSoon();
		}
		this.warmCwd = warmCwd || process.cwd();
		mkdirSync(path.join(dataDir, 'uploads'), { recursive: true });
		mkdirSync(path.join(dataDir, 'cache'), { recursive: true });
		setInterval(guard('sweep', () => this.sweep()), 60_000).unref(); // guard (lib/shutdown.mjs): a throw in a timer is logged, never the end of every chat
		// RAM-only secret forms past their time (lib/secrets.mjs): at start (left from before a restart) and every minute
		const ram = () => sweepRam().then(() => AK.expireRamForms(this)).catch(() => {}); ram(); setInterval(guard('ram forms', ram), 60_000).unref();
		setInterval(guard('progress', () => this.pollProgress()), 500).unref();
		this.wfWatch = new WorkflowWatch();
		setInterval(guard('workflows', () => this.pollWorkflows()), 3000).unref();
	}

	/* ----- models ----- */
	// The rows Claude Code's own /model picker shows: names, descriptions, what each alias resolves to. The
	// SDK answers only once a process is live, so the last answer is kept in the store and the sheet has the
	// full list for an asleep session and right after a restart. Every wake refreshes it, so a new Claude
	// Code release (the SDK's bundled binary) changes the picker on its own.
	setModels(list) {
		const rows = (list || []).map((x) => ({ value: x.value, resolvedModel: x.resolvedModel || null, name: x.displayName || x.value, description: x.description || '', ...(Array.isArray(x.supportedEffortLevels) ? { efforts: x.supportedEffortLevels } : {}), ...(x.supportsEffort === false ? { noEffort: true } : {}) }));
		if (!rows.length) return;
		this.models = withLocal(rows); this.store.data.models = rows; this.store.saveSoon();
	}

	// Asked once at boot so the picker is right before any session has woken. The list only exists inside a
	// live Claude Code process, and a cold cache used to leave the sheet on four bare fallback names until
	// something woke (Sean hit that 14 hours after a restart on 2026-09-24). `startup()` pre-warms a
	// subprocess and answers in under a second: no prompt is sent, so no tokens and no transcript. On any
	// failure the list cached in the store stands.
	async warmModels() {
		try { this.setModels(await this.ask((q) => q.supportedModels())); return this.models.length; } catch { return 0; }
	}

	// One question for Claude Code itself, with no session involved: a pre-warmed subprocess, asked, closed.
	async ask(fn, account = DEFAULT_ACCOUNT) {
		let warm = null, q = null, release = null;
		try {
			// mcpServers {} + strictMcpConfig (MCP review, 2026-11-28): /api/usage asks through here per account on every page load and every 10 min,
			// and each ask started every MCP server of the profile (SSH to the Mac, Python servers, connectors) only to kill them ~0.4 s later
			warm = await this.startup({ options: { cwd: this.warmCwd, env: accountEnv(account), permissionMode: 'default', allowedTools: [], mcpServers: {}, strictMcpConfig: true, spawnClaudeCodeProcess: runnerSpawner() } });
			const never = new Promise((r) => (release = r));
			q = warm.query((async function* () { await never; })());
			return await Promise.race([fn(q), new Promise((_, rej) => setTimeout(() => rej(new Error('timed out')), 20_000))]);
		} finally { try { release?.(); if (q) q.close?.(); else warm?.close?.(); } catch {} }
	}

	/* ----- usage ----- */
	// How much of the plan's limits is used and when each resets: the numbers behind Claude Code's /usage,
	// for Settings (Sean, 2026-10-04). Asked the way warmModels asks, so it answers with every session asleep
	// and costs no tokens. The SDK marks the call experimental (the long name is theirs): if a release renames
	// or reshapes it, Settings says it could not check and nothing else is affected. An answer is kept for a
	// minute, so reopening Settings does not start another process and ask claude.ai again.
	// fresh: skip the kept answer (Spares.recheck: a minute-old "room" must not clear a limit that was just hit)
	usage(account = DEFAULT_ACCOUNT, { fresh = false } = {}) {
		this.usageKeptBy ||= {}; this.usageAskingBy ||= {};
		const kept = this.usageKeptBy[account];
		if (kept && !fresh && Date.now() - kept.at < 60_000) return Promise.resolve(kept);
		return (this.usageAskingBy[account] ||= this.ask((q) => q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }), account).then((u) => {
			const rl = u?.rate_limits;
			if (!u?.rate_limits_available || !rl) return { rows: [], why: 'Shows when the box is signed in to a Claude plan.' };
			const H5 = 5 * 3600_000, D7 = 7 * 864e5, row = (label, w, windowMs) => (typeof w?.utilization === 'number' ? { label, percent: Math.round(w.utilization), resetsAt: Date.parse(w.resets_at) || null, windowMs } : null); // windowMs: only the NEXT reset is sent, so the page's pace tick (js/usage-pace.js) takes the last as resetsAt - windowMs
			const perModel = Array.isArray(rl.model_scoped) ? rl.model_scoped.map((m) => row(`Current week (${m.display_name})`, m, D7)) : [row('Current week (Opus)', rl.seven_day_opus, D7), row('Current week (Sonnet)', rl.seven_day_sonnet, D7)];
			const rows = [row('Current session', rl.five_hour, H5), row('Current week (all models)', rl.seven_day, D7), ...perModel].filter(Boolean);
			if (!rows.length) return { rows, why: 'Claude Code answered without any limits.' };
			return (this.usageKeptBy[account] = { rows, at: Date.now() });
		}, (e) => ({ rows: [], why: `Could not ask Claude Code (${e.message}).` })).finally(() => { this.usageAskingBy[account] = null; }));
	} usageLive(account = DEFAULT_ACCOUNT, o) { return this.usage(account, o).then((u) => liveUsage(this, account, u)); } pushUsage(login, o = {}) { return pushUsage(this, login, { ...o, accounts: ACCOUNTS }); } refreshUsage(login) { return refreshUsage(this, login, { accounts: ACCOUNTS }); } // usageLive: what /api/usage answers, the plan's rows with what the last rate_limit_event and a limit in force add (lib/usage-live.mjs); usage() stays the plan's own (Spares.recheck)

	/* ----- images ----- */
	cacheImage(source) {
		const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' }[source.media_type] || 'bin';
		const name = createHash('sha1').update(source.data).digest('hex').slice(0, 20) + '.' + ext;
		const file = path.join(this.dataDir, 'cache', name);
		if (!existsSync(file)) writeFileSync(file, Buffer.from(source.data, 'base64'));
		return `/cache/${name}`;
	}

	/* ----- views ----- */
	async view(id) {
		let v = this.views.get(id);
		// A loaded view nobody is using is a snapshot of the transcript: when the file has changed size since (a terminal, Remote Control
		// or `claude -p` session wrote to it), its log is read again in place under a new epoch, as a rewind does, so the chat never
		// opens stale. Before prefetch (2026-11-17) this could only happen within 10 minutes of closing a chat.
		if (v && v.loaded && evictable(v) && (v.historyMissing ? this.machineOf(v).online : v.diskSize != null && this.diskSize(v) !== v.diskSize)) { // historyMissing: its machine was offline when it loaded (lib/machines-wire.mjs)
			v.events = []; v.replayCards.clear(); v.partial = null; v.epoch = randomUUID().slice(0, 8); v.floor = 0; v.loaded = false; v.loading = null; v.historyMissing = false;
		}
		if (!v) {
			const list = await this.sessions();
			// One View per chat. Requests that arrive together for a chat not in memory (after a restart, or once an idle chat's view
			// was let go) all wait on the list above, and each used to make its own View; the last one stored won. A page whose event
			// stream had got one of the others listened to a View nothing wrote to any more: its messages, queued ones included, and
			// Claude's replies went to the stored one and showed only after a reload (Ben, 2026-11-23, task board). So whoever comes
			// back from the wait later takes the View stored first; from this check to views.set nothing awaits.
			v = this.views.get(id);
			if (!v) {
				const meta = this.store.session(id);
				const info = list.find((s) => s.sessionId === id);
				const cwd = meta?.cwd || info?.cwd;
				if (!cwd) return null;
				v = new View(this, id, cwd, meta?.account || info?.account || DEFAULT_ACCOUNT, meta?.machine || info?.machine); if (meta && !meta.machine && isRemote(info?.machine)) this.adoptMachine(id, info.machine);
				v.sdkTitle = info?.customTitle || info?.summary || info?.firstPrompt || null;
				// messages that were waiting when the server stopped: shown again, never sent behind Sean's back
				v.queued = [...strayInflight(meta), ...(meta?.queued || [])].map((q) => ({ id: q.id, text: q.text, images: q.images || [], files: q.files || [], at: q.at, ...(q.hidden ? { hidden: true } : {}), ...(q.system ? { system: true } : {}), ...(VIA.has(q.via) ? { via: q.via } : {}), ...injItem(q.src, q.srcChats), ...(q.qt?.lead ? { qt: q.qt } : {}), ...(q.again ? { again: q.again } : {}), reason: q.reason === UNSENT.restart ? UNSENT.restart : (q.system || q.again) && (q.reason === UNSENT.after || q.reason === UNSENT.slot) ? (this.restartBlocks(v) ? UNSENT.restart : UNSENT.after) : UNSENT.held }));
				// a wake-up message that a restart cut off mid-turn ('after'/'slot') is build's own, not Ben's to resend: it goes out by itself. Stop and an error leave it 'held' like his.
				if (strayInflight(meta).length) { v.saveQueue(); this.store.upsertSession(id, { inflight: undefined }); } // in flight when the server died: chips now
				if (v.queued.some((q) => (q.system || q.again) && q.reason === UNSENT.after)) { const t = setTimeout(() => this.drain(v), 0); t.unref?.(); } // build's own wake-up messages are not Ben's to resend: they go out once the chat can take them
				this.views.set(id, v);
			}
		}
		v.lastTouched = Date.now();
		if (!v.loaded) { v.loading ||= this.loadHistory(v); await v.loading; }
		return v;
	}

	// A subagent's transcript (<session>/subagents/agent-<id>.jsonl) as chat events, for the read-only viewer.
	// normalize() needs a view only for question cards and images: a stand-in carries those.
	async subagent(v, agentId, run = null) {
		// a workflow's agent lives under subagents/workflows/<run>/: read it pinned to that run (lib/workflow-watch.mjs); only the two ids come from the page. No sync directory scan: the memo, else an async lookup
		const msgs = run ? await readAgentMessages(sessionFolder(this.pathMemo?.get(v.id) || await transcriptPathAsync(v.id, v.cwd, v.account)), run, agentId).catch(() => [])
			: await this.sdk(v, (o) => getSubagentMessages(v.id, agentId, o)).catch(() => []);
		const stand = { replayCards: new Map(), mgr: this };
		// its lines carry the parent's tool-use id, which normalize() reads as "inside a subagent" and would drop the prompt: clear it
		const events = []; for (const m of msgs) for (const ev of normalize({ ...m, parent_tool_use_id: null }, stand, { live: false })) events.push(ev);
		const task = v.live?.tasks.get(agentId);
		let running = Boolean(task);
		if (run) { const w = [...(v.live?.wfDetail.values() || [])].find((d) => d.run === run); running = Boolean(w?.agents.some((a) => a.id === agentId && a.state === 'running')); }
		return { agentId, events, running, description: task?.description || null };
	}

	async loadHistory(v) {
		try {
			const readAt = Date.now(); let msgs = await this.sdk(v, (o) => getSessionMessages(v.id, o)); // readAt: cards opened during the read are not judged (lib/stale-cards.mjs)
			// A rewind only reaches the transcript once the next message is sent. Until then the point lives
			// in meta.json, so an evicted view or a restart shows (and resumes from) the rewound state.
			const cutAt = this.store.session(v.id)?.resumeAt;
			if (cutAt) { const i = msgs.findIndex((m) => m.uuid === cutAt); if (i >= 0) msgs = msgs.slice(0, i + 1); }
			dropRead(v, msgs); if (v.queued.some((q) => q.again)) await dropReadIn(v, await transcriptFileOf(this, v)); // a message queued again that the CLI read after all
			for (const m of await withEarlier(this, v, msgs)) for (const ev of normalize(m, v, { live: false })) { // withEarlier: the SDK gives only the chain since the last compaction; what came before, from the transcript (lib/pre-compact.mjs)
				v.emit(ev);
				// a script's inner calls are not in the transcript: they come from its side file (lib/script.mjs)
				if (ev.t === 'assistant' && !ev.parent) for (const b of ev.blocks) if (b.type === 'tool_use' && b.name === SCRIPT_TOOL) for (const s of scriptSteps(this.dataDir, v.id, b.id)) v.emit(s);
			}
			// a card whose answer never made it to disk (the process died while it was up) cannot be answered now
			for (const reqId of v.replayCards.keys()) v.emit({ t: 'resolved', reqId, cancelled: true });
			v.replayCards.clear(); if (this.openAsks(v.id)) withdrawStale(this, v, msgs, { before: readAt }); // an open card whose posted result is not in this chain (a rewound turn, a process that died first): withdrawn (lib/stale-cards.mjs)
			// updates on followed work that Claude has not been told yet (they ride with the next message): not in the transcript yet
			for (const n of this.store.session(v.id)?.followNotes || []) if (n.items) v.emit({ t: 'follow', items: n.items });
		} catch (err) { if (isRemote(v.machine) && !this.machineOf(v).online) v.historyMissing = true; else if (!/not found|ENOENT/i.test(String(err?.message))) console.error('history', v.id, err?.message); } // a machine still offline (build just restarted): read again once it is back
		v.diskSize = this.diskSize(v);
		v.histSeq = v.seq; // everything up to here was replayed from the transcript: its `at` is the load time, not when it happened (lib/viz.mjs)
		v.loaded = true;
	}
	diskSize(v) { try { const f = this.pathFor(v.id, v.cwd, v.account); return f ? statSync(f).size : 0; } catch { return 0; } }

	// the model a new chat on this profile starts on: the profile's own pick ('' = Claude Code's default), else the one-for-all pick
	modelFor(account) { return (Object.hasOwn(this.newModels, account) ? this.newModels[account] : this.newModel) || null; }

	async create({ cwd, account = DEFAULT_ACCOUNT, machine = 'local', meta = {} }) { // meta: more store entries from the start (a meeting host's meetingOnly, lib/meeting-host.mjs)
		if (!ACCOUNTS.some((a) => a.name === account)) throw Object.assign(new Error('unknown account'), { status: 400 });
		if (this.mayRun && !this.mayRun(cwd)) throw Object.assign(new Error('This instance may only run sessions inside its scratch folder.'), { status: 403 });
		const id = randomUUID();
		const autoHue = meta.meetingOnly ? null : this.newHue(id);
		// the model picked for new chats in App Settings (Ben, 2026-11-17), stored as this chat's own pick so it shows in its sheet; unset = Claude Code's default
		this.store.upsertSession(id, { cwd, account, origin: 'build', createdAt: Date.now(), seenAt: Date.now(), ...(this.modelFor(account) ? { model: this.modelFor(account) } : {}), ...(autoHue != null ? { autoHue } : {}), ...(this.newMode ? { mode: this.newMode } : {}), ...meta }); // newMode: Settings' permission mode for new chats (lib/new-mode.mjs)
		if (isRemote(machine)) this.store.upsertSession(id, { machine }); const v = new View(this, id, cwd, account, machine); v.loaded = true;
		this.views.set(id, v);
		if (!meta.meetingOnly) { this.listCache = this.listing = null; this.pingFeed(); } // a meeting host is in no list
		return v;
	}

	newHue(id) { return this.hues.next(id, [...this.views.values()].filter((v) => v.live).map((v) => v.id)); } // from the shuffled bag, avoiding open chats (lib/marks.mjs)
	// Waking takes an await (is there a transcript on disk?). Two messages arriving together
	// must share one wake, or two claude processes end up writing the same transcript.
	ensureLive(v, opts = {}) {
		if (v.live) return Promise.resolve(v.live);
		return (v.waking ||= this.wake(v, opts).finally(() => { v.waking = null; }));
	}

	/* ----- spare logins (lib/spares.mjs; Ben, 2026-11-18) -----
	   Who pays for a process is chosen when it starts (wake): the chat's own login, unless that login is known to be at a
	   usage limit and a spare has room. A turn refused for a limit ends that process and carries on in a new one on the next
	   spare (failover). An idle process paid by the wrong login is replaced at the next message (payerStale). */
	// Checked 2026-11-18 (2.1.327): with CLAUDE_CODE_OAUTH_TOKEN set, every locally configured MCP server, skill, plugin and hook
	// still loads, but Claude Code loads no claude.ai connectors and no claude.ai-synced skills (anthropic-skills:*)
	// the model a chat's next process runs: its pick (newer than a process being replaced), else the live one's, else the last it ran
	chatModel(v) { const meta = this.store.session(v.id) || {}; return meta.model || v.live?.model || meta.ran || null; }
	choosePayer(v) { if (wantsLocal(this.store.session(v.id)?.model) || (isRemote(v.machine) && v.payKey)) { v.pay = null; return; } // a remote chat on an account no profile uses: no spare pays for it // a local chat uses no login at all (lib/local-llm.mjs)
		const own = v.account, model = this.chatModel(v), pick = this.spares.choose(own, v.tried || undefined, { model }), was = v.pay?.login || own;
		v.pay = pick.login === own ? null : pick;
		if (!v.switching && pick.login !== was) {
			if (v.pay) v.emit(noteWithTimes(`The ${own} login is out for this chat (${this.spares.reason(own, model) || 'usage limit'}), so it runs on the ${spareLabel(this.spares, pick.login)} (${SPARE_KEEPS}${pick.kind === 'api' ? '; billed per token' : ''}).`, [[this.spares.limitedFor(own, model), 'full']]));
			else if (isSpare(was)) v.emit({ t: 'note', text: `Back on the ${own} login.` });
		}
	}
	/* An idle process paid by the wrong login: the own login has room again (or a spare now has), or an API key pays although the
	   profile's policy no longer lets it (Allow API fallback turned off, or only the model's own cap was in the way): never left billing
	   per token; the next message goes to the own login, and a refusal there stops the chat with a note instead (2026-12-10). */
	payerStale(v) {
		const live = v.live;
		if (!live || live.local || (isRemote(v.machine) && v.payKey) || busyWhy(live, { deep: true }) || v.queued.length) return false; // an unmatched remote account has no spares to move to
		const want = this.spares.choose(v.account, v.tried || undefined, { model: live.model || this.chatModel(v), quiet: true });
		return want.login !== live.payer && (!want.none || this.spares.kindOf(live.payer) === 'api');
	}
	/* An idle process started on a system prompt that has changed since (a segment edited in Settings, the kind's list, this chat's
	   own prompt): the next message starts a fresh one, resumed on the same transcript. The kind is the one it started as, so
	   switching conversation mode alone still goes by the on/off note, not a restart. */
	promptStale(v) {
		const live = v.live;
		if (!live || busyWhy(live, { deep: true }) || v.queued.length || live.promptText == null) return false;
		return this.prompts.compose(live.promptKind, this.store.session(v.id) || {}, { convo: live.promptConvo }) !== live.promptText;
	}
	failover(v, live) { return failover(this, v, live); } // lib/failover.mjs
	// the computer a chat runs on (lib/machine.mjs): this one, or a paired machine (this.paired: lib/remote-machine.mjs, set by server.mjs); sdk(): an SDK transcript reader run against it
	machineOf(v) { return !isRemote(v?.machine) ? this.local : this.paired?.get(v.machine) || new MissingMachine(v.machine); } adoptMachine(id, machine, v = this.views.get(id)) { return adoptMachine(this, id, machine, v); } sdk(v, fn) { return this.machineOf(v).sdk(v.account, v.cwd, fn, v.id); }

	async wake(v, { resumeAt } = {}) {
		refuseGuarded(this.store, v.id); if (this.mayRun && !this.mayRun(v.cwd)) throw Object.assign(new Error('This instance may only run sessions inside its scratch folder.'), { status: 403 }); await this.machineOf(v).checkCwd(v.cwd, v); // a renamed or deleted folder: say so (lib/cwd-check.mjs)
		// the previous process on this transcript must be gone first (see Live.sleep)
		if (v.closing) { await Promise.race([v.closing, new Promise((r) => setTimeout(r, 12_000))]); v.closing = null; } if (v.account === DEFAULT_ACCOUNT && !isRemote(v.machine)) await this.hostHistory.ensure(v.cwd); // a mapped Windows folder: its chats file in the host's folder (lib/host-history.mjs)
		const fresh = v.freshNext; v.freshNext = false; // fresh: the transcript was missing, this process starts a new session under the same id (lib/fresh-start.mjs)
		const found = !fresh && Boolean(await this.sdk(v, (o) => getSessionInfo(v.id, o)).catch(() => null));
		resumeAt ??= this.store.session(v.id)?.resumeAt || undefined; // a rewind that has not been written yet
		this.choosePayer(v);
		const onDisk = isRemote(v.machine) ? ((v.hostRun = false), found) : await hostStart(v, this.store.session(v.id), found, { fresh, env: accountEnv(v.account), configDir: acctDir(v.account) || path.join(HOME, '.claude'), find: () => this.hostHistory.transcript(v.id, v.cwd), upsert: (p) => this.store.upsertSession(v.id, p) }); // host mode, per chat (lib/host-chat.mjs)
		v.live = new Live(v, { resume: onDisk, resumeAt }); v.restartWanted = false; if (onDisk && found && !v.hostCwd) checkOnStart(this, v, { resumeAt, read: () => this.sdk(v, (o) => getSessionMessages(v.id, o)) }); // open cards it will not have (lib/stale-cards.mjs); not a Windows host's chat, whose transcript lives there
		this.store.upsertSession(v.id, { cwd: v.cwd, account: v.account, origin: this.store.session(v.id)?.origin || 'adopted' });
		v.pushStatus();
		return v.live;
	}

	/* Voice pre-warm (2026-11-19, task board: "pre-warm the voice pipeline so the next turn streams its reply into voice sooner"):
	   the conversation bar calls this when conversation mode starts and when he starts talking, seconds before his words reach
	   Claude, so an asleep chat's claude process (3-6 s to start and resume) is up by then. No turn, no tokens, no working slot:
	   only the process the next message would start anyway. A live one just counts as active, so the 30-minute sleep sweep
	   leaves it alone while he talks. Never during a move, a login switch or a turn being started; a test instance's refusal is
	   answered, not thrown. Not while a deploy waits to restart. A stale idle process (payer or prompt changed) is left for deliver() to replace as before. */
	async prewarm(v) {
		if (v.live) { if (!v.live.working) v.live.lastActivity = Date.now(); return 'live'; }
		if (v.waking) return v.waking.then(() => 'live', () => 'error');
		if (v.starting || v.moving || v.switching || this.store.session(v.id)?.pendingMove) return 'busy'; // v.closing (a process still exiting) is waited for by wake()
		if (this.mayRun && !this.mayRun(v.cwd)) return 'refused';
		if (this.restartBlocks(v)) return 'held'; // a deploy is waiting to restart: a process started now would only be killed
		const live = await this.ensureLive(v); live.lastActivity = Date.now();
		return 'woke';
	}

	// `starting` is set synchronously, before any await, so simultaneous messages cannot all slip under the cap
	working() { let n = 0; for (const v of this.views.values()) if (v.live?.working || v.starting) n++; return n; }
	guard(v) { if (this.mayRun && !this.mayRun(v.cwd)) throw Object.assign(new Error('This instance may only touch sessions inside its scratch folder.'), { status: 403 }); }

	/* ----- sending ----- */
	/* ----- question cards and secret forms: lib/asks.mjs ----- */
	asksOf(...a) { return AK.asksOf(this, ...a); }
	openAskIds(...a) { return AK.openAskIds(this, ...a); }
	openAsks(...a) { return AK.openAsks(this, ...a); }
	openAsk(...a) { return AK.openAsk(this, ...a); }
	secretsOf(...a) { return AK.secretsOf(this, ...a); }
	openSecrets(...a) { return AK.openSecrets(this, ...a); }
	openSecret(...a) { return AK.openSecret(this, ...a); }
	waitSecret(...a) { return AK.waitSecret(this, ...a); }
	saveSecret(...a) { return AK.saveSecret(this, ...a); }
	cancelSecret(...a) { return AK.cancelSecret(this, ...a); }
	secretFileSet(...a) { return AK.secretFileSet(this, ...a); }
	markSecretFile(...a) { return AK.markSecretFile(this, ...a); }
	isSecretFile(...a) { return AK.isSecretFile(this, ...a); }
	secretRealpath(...a) { return AK.secretRealpath(this, ...a); }
	// Updates on work a chat follows (lib/follows.mjs, wired in server.mjs): shown at once as a row; Claude hears them into its running
	// turn, or as a new turn when `urgent` (asking Ben, failed), else with the chat's next message (meta followNotes, survives a restart). `text` (no items, no row): build's own word for Claude by the same path (a tunnel machine docked here, routes/desktop.mjs)
	async noteFollow(v, items, { urgent, text = null } = {}) {
		if (items) v.emit({ t: 'follow', items });
		if (v.live?.working || v.starting || urgent) return this.tellClaude(v, text || followNote(items));
		const meta = this.store.session(v.id) || {};
		this.store.upsertSession(v.id, { followNotes: [...(meta.followNotes || []), text ? { at: Date.now(), text: String(text).slice(0, 4000) } : { at: Date.now(), items }].slice(-100) });
	}
	takeFollowNotes(v) {
		const notes = this.store.session(v.id)?.followNotes;
		if (!notes?.length) return null;
		this.store.upsertSession(v.id, { followNotes: null });
		const items = notes.flatMap((n) => n.items || []); return [...notes.filter((n) => n.text).map((n) => n.text), ...(items.length ? [followNote(items)] : [])].join('\n');
	}
	// a hidden message for Claude (answers to a card, a secret saved, shared desktop actions with their screen: stored images): into the running turn when it works, else a new turn
	async tellClaude(v, text, images = []) {
		const item = { id: randomUUID().slice(0, 8), text, images, files: [], reason: null, at: Date.now(), hidden: true };
		const hold = (reason) => { item.reason = reason; v.queued.push(item); v.saveQueue(); v.pushStatus(); return { queued: true }; };
		if (v.switching) hold(UNSENT.after);
		else if (v.live?.working || v.starting) await this.deliver(v, item); // into the running turn, between its steps
		else await this.start(v, item, hold);
	}
	latestAsk(...a) { return AK.latestAsk(this, ...a); }
	waitAsk(...a) { return AK.waitAsk(this, ...a); }
	withdrawAsk(...a) { return AK.withdrawAsk(this, ...a); }
	answerAsk(...a) { return AK.answerAsk(this, ...a); }

	async message(v, { text, images = [], files = [], when = 'now', system = false, via = null, src = null, srcChats = null, qt = null, cid = null }) { // qt: a Quick thought's wrapper (public/js/injected.js qtRecord), sent to the model around `text` but never shown // src: what build put in this message for (public/js/injected.js KINDS); srcChats: a status note's chat ids, line by line // via: 'spoken' | 'typed' for Ben's own words (msgModeNote); none for build's and other chats'
		this.guard(v); refuseGuarded(this.store, v.id);
		// a message from him while Claude waits on a card (wait_for_answer) ends the wait, so it is never stuck behind the card:
		// the card stays open and the message goes in next (Ben, 2026-11-19: "messages shouldn't get stuck behind a question")
		if (!system) for (const [, w] of v.heldAsks?.() || []) w.resolve({ state: 'open', interrupted: true }); // build's own wake-up message (lib/wakes.mjs) is not him: it leaves a wait alone
		// /clear inside a live process moves the CLI to a new transcript while we keep the old id: the
		// conversation splits. In this app "clear" means a new session, which the page does itself.
		if (!qt?.lead && /^\/(clear|reset|new)\b/.test(text.trim())) throw Object.assign(new Error('Start a new session instead of /clear (the + New session button, or type /clear on its own in the message box).'), { status: 409 });
		const stored = images.map((img, i) => this.saveUpload(v.id, img, i));
		// pdfinfo makes saving a file async: take a place in line first, so a later text message cannot be delivered before this one
		const prev = v.prepChain; let release; v.prepChain = new Promise((r) => { release = r; });
		let storedFiles;
		try { storedFiles = files.length ? await Promise.all(files.map((f, i) => this.saveFile(v.id, f, i).then((s) => this.machineOf(v).place(v.id, s)))) : []; await prev; } finally { release(); }
		const item = { id: randomUUID().slice(0, 8), text, images: stored, files: storedFiles, reason: null, at: Date.now(), ...(system ? { system: true } : {}), ...(!system && VIA.has(via) ? { via } : {}), ...injItem(src, srcChats), ...(qt?.lead ? { qt } : {}), ...(typeof cid === 'string' && cid ? { cid } : {}) }; // cid: the page's id for the send, back on its user event (js/composer.js: a send that timed out but arrived)
		const busy = v.live?.working || v.starting;
		const hold = (reason) => { item.reason = reason; v.queued.push(item); v.saveQueue(); v.pushStatus(); return { queued: true }; };
		if (v.switching) return hold(UNSENT.after); // moving to a spare login (failover): it follows the turn that carries on there
		// preempt also when the turn has just ended but the queue has not been drained yet: it goes first, not last
		if (when === 'interrupt' && (busy || v.queued.some((q) => q.reason !== UNSENT.held))) return this.preempt(v, item, hold);
		if (busy && when === 'after') return hold(UNSENT.after);
		if (busy) { await this.deliver(v, item); return { queued: false }; } // `now`: into the running turn
		return this.start(v, item, hold);
	}

	// a message that begins a new turn in a chat that is not working
	async start(v, item, hold) {
		// a deploy is waiting for the running work to finish (restartHeld): a NEW turn waits for the restart, a word into a running one goes in
		if (this.restartBlocks(v)) { v.emit({ t: 'note', text: RESTART_NOTE }, { store: false }); return hold(UNSENT.restart); }
		// older messages are still waiting their turn (a result just landed): keep the order
		if (v.queued.some((q) => q.reason !== UNSENT.held)) { const r = hold(UNSENT.after); this.drain(v); return r; }
		if (this.working() >= MAX_WORKING) { v.emit({ t: 'note', text: `${MAX_WORKING} sessions are already working. This message goes out as soon as one finishes.` }, { store: false }); return hold(UNSENT.slot); }
		await this.deliver(v, item);
		return { queued: false };
	}

	/* Preempt (2026-11-18, task board: "messages between chats should be able to interrupt a busy chat instead of waiting in
	   the queue"): `when: 'interrupt'` stops the running turn, like Stop, and the message goes out first as the next turn.
	   Unlike Stop, what else is waiting stays queued (not held) and follows it. Not over a question card or approval (that turn
	   is waiting for Ben, and interrupting would throw his card away) and not while a deploy holds new turns (the work would be
	   cut and the message would still wait for the restart): then it goes into the running turn like `now`. Since 2026-11-19
	   it is no longer the default for messages between chats (`now` is); it takes an explicit `cut: true` on the control socket. */
	async preempt(v, item, hold) {
		// a message that is still waking the process: let that turn begin, so there is something to interrupt
		for (const end = Date.now() + (this.preemptWaitMs ?? 5000); v.starting && Date.now() < end;) await new Promise((r) => setTimeout(r, 50));
		if (v.switching) return { ...hold(UNSENT.after), preempted: false, why: 'it is moving to a spare login; it follows that' }; // failover began during the wait
		const live = v.live;
		// not working, but older messages wait their turn: either the turn has just ended and afterTurn() has not drained yet,
		// or the process is still waking (a slow wake outlasts the loop). Either way M goes FIRST in line, not behind them
		// (start() would append it, and while starting, deliver() would make it a mid-turn word of that first message).
		if (!live?.working && (v.starting || v.queued.some((q) => q.reason !== UNSENT.held))) {
			const starting = v.starting;
			item.reason = UNSENT.after; v.queued.unshift(item); v.saveQueue(); v.pushStatus(); this.drain(v);
			// still waking: drain once that is over too, so a wake that fails (no turn ends, no process closes) cannot strand it
			if (starting) { const end = Date.now() + 60_000; const again = () => { if (v.starting && Date.now() < end) setTimeout(again, 200).unref?.(); else this.drain(v); }; again(); }
			return { queued: v.queued.includes(item), preempted: false, why: starting ? 'the chat is still starting; it goes first after that message' : 'nothing to interrupt; it is first in line' };
		}
		if (!live?.working) return { ...(await this.start(v, item, hold)), preempted: false }; // it finished meanwhile: an ordinary send
		// a chat that is itself waiting on another chat's reply (send with reply: true / get_reply; send_message_with_reply before 2026-12-11) is not cut: an answer sent
		// back to it would end the very wait it is in. It reads the message after that turn.
		const awaiting = [...(live.openTools?.values() || [])].some((n) => /(^|__)(buildctl__send|send_message_with_reply|get_reply)$/.test(n || ''));
		const why = live.pending.size ? `it is waiting for an answer from ${USER_NAME}` : this.restartBlocks(v) ? 'build is waiting to restart for an update' : awaiting ? 'it is waiting for a reply from another chat' : null;
		// not cut then, but not parked behind the whole turn either (2026-11-19: messages held behind a question card reached the
		// chat minutes after Ben had answered): into the running turn, which sees it at its next step (after Ben's answer, or
		// after the reply it waits for)
		if (why) { await this.deliver(v, item); return { queued: false, preempted: false, why: `${why}; it went into the running turn instead and is seen at its next step` }; }
		item.reason = UNSENT.after; item.cut = true; v.queued.unshift(item); v.saveQueue(); v.pushStatus(); // cut: the chip says it goes next, once this turn has stopped
		await this.cut(v, 'Interrupted: a message from another chat goes first.');
		// not "queued": it is first in line and goes out the moment the stopped turn has ended (afterTurn() drains it)
		return { queued: false, preempted: true };
	}
	// stop the running turn so the front of the queue goes next (afterTurn() drains it); other waiting messages stay queued
	async cut(v, note) {
		v.emit({ t: 'note', text: note });
		v.live.preempted = true; // the cut turn's result says so, for a chat waiting on its reply (askreply.mjs)
		try { await v.live.q.interrupt(); } catch { for (const q of v.queued) delete q.cut; v.pushStatus(); } // not stopped: the chip must not say it is
	}

	/* Jump the queue (Ben, 2026-11-18: "queued messages should also get a button to jump the queue"): the ⤒ on a waiting chip.
	   While Claude works, the running turn is stopped and this message starts the next one, ahead of the others (a preempt
	   from his own queue). Not working: it just goes first in line, as push() does. */
	async jump(v, itemId) {
		this.guard(v);
		const i = v.queued.findIndex((q) => q.id === itemId); const item = v.queued[i];
		if (!item) throw Object.assign(new Error('That message is no longer waiting.'), { status: 404 });
		const live = v.live;
		if (!live?.working || v.starting) return this.push(v, itemId);
		if (live.pending.size) throw Object.assign(new Error('Claude is waiting for your answer. Answer it first, or press Stop.'), { status: 409 });
		if (this.restartBlocks(v)) throw Object.assign(new Error('build is waiting to restart for an update, so no new turn can start. Use ↑ to send it into the running turn.'), { status: 409 });
		v.queued.splice(i, 1); item.reason = UNSENT.after; item.cut = true; v.queued.unshift(item); v.saveQueue(); v.pushStatus();
		await this.cut(v, 'Interrupted: a queued message goes first.');
		return { sent: !v.queued.includes(item), preempted: true };
	}

	async deliver(v, item) {
		// a planned move (move_chat) goes first, so the message starts the process in the new folder; not into a running turn
		if (v.moving || (!v.live?.working && this.store.session(v.id)?.pendingMove)) {
			const mine = !v.moving; await (v.moving || this.settleMove(v, { drain: false }));
			// a move started elsewhere drained the queue as it ended: this message waits behind whatever that started
			if (!mine && (v.starting || v.live?.working)) { item.reason = UNSENT.after; v.queued.push(item); v.saveQueue(); v.pushStatus(); return; }
		}
		v.starting = true; // synchronously, so the cap sees this session before the wake finishes
		try {
			// an idle process paid by the wrong login (its own login is back, maybe reset early: Spares.recheck; or it ran out and a spare has room): start a fresh one
			if (!item.hidden) await this.spares.recheck(v.account, () => this.usage(v.account, { fresh: true })); if (v.live && !v.switching && !item.hidden && (this.payerStale(v) || this.promptStale(v) || restartDue(v, busyWhy) || compactStale(this, v, busyWhy(v.live, { deep: true })) || (!busyWhy(v.live, { deep: true }) && localMismatch(v.live, this.store.session(v.id)?.model)))) await v.live.sleep('idle'); // … or one on the other server (a local model picked or dropped: lib/local-llm.mjs; unlike the two above, queued messages don't hold it back: they belong on the new server)
			const live = await this.ensureLive(v);
			if (item.again && await readAlready(await transcriptFileOf(this, v), item.again)) { readAfterAll(v, item.again); setTimeout(() => this.drain(v), 0); return; } // queued again when its process ended: the transcript shows it was read after all (lib/msg-delivery.mjs)
			const fnote = this.takeFollowNotes(v), imgs = item.images.map((img) => ({ type: 'image', source: { type: 'base64', media_type: img.mediaType, data: img.data || readFileSync(path.join(this.dataDir, img.url)).toString('base64') } })); // fnote: updates on followed work that waited for this chat's next message (lib/follows.mjs); imgs: also a hidden message's (a desktop's screen), from the file after a restart
			if (item.hidden) { const uuid = randomUUID(); live.send([...(fnote ? [{ type: 'text', text: fnote }] : []), ...imgs, { type: 'text', text: item.text }], uuid); return; } // build's own word to Claude (failover), not shown
			const content = [];
			content.push(...imgs);
			// meeting mode (lib/meeting.mjs): the transcript lines that came in since the last message, ahead of what he typed
			const meetingMeta = this.store.session(v.id)?.meeting;
			const mt = item.text && this.meeting && (meetingMeta || this.meeting.has(v.id)) ? this.meeting.brief(v.id, Boolean(meetingMeta)) : null;
			if (mt) content.push({ type: 'text', text: mt });
			if (fnote) content.push({ type: 'text', text: fnote });
			if (item.text) content.push({ type: 'text', text: item.qt ? qtWrap(item.qt, item.text) : item.text }); if (item.via) content.push({ type: 'text', text: msgModeNote(item.via, this.store.session(v.id)?.convo) }); if (item.via && this.whereNote) { const wn = await this.whereNote(v, live); if (wn) content.push({ type: 'text', text: wn }); } // the concierge's map of machines and projects (lib/concierge-map.mjs) // via: how Ben's own message came in, and the mode now (lib/prompts.mjs)
			// conversation mode switched while this process was already running: its system note cannot change (and restarting
			// would throw the prompt cache away), so the first message after the switch carries the news. Not shown in the chat.
			if (v.convoBrief && item.text) { content.push({ type: 'text', text: this.prompts.note(v.convoBrief === 'on' ? 'convoOn' : 'convoOff') }); v.convoBrief = null; } const heard = v.heard && item.text && takeHeardNote(v, { off: !this.store.session(v.id)?.convo }); if (heard) content.push({ type: 'text', text: heard }); // conversation mode: how much of the last spoken reply he actually heard (lib/voice-heard.mjs)
			for (const k of ['movedNote', 'meetingNote']) { const note = this.store.session(v.id)?.[k]; if (note && item.text) { content.push({ type: 'text', text: note }); this.store.upsertSession(v.id, { [k]: null }); } } // told once with the next message: the chat was moved (see move()), or started from a meeting (lib/meeting-host.mjs)
			if (item.files?.length) content.push({ type: 'text', text: item.files.map(attachedLine).join('\n') });
			const uuid = randomUUID(); // ours, and the transcript's: rewind and fork address messages by it
			const uev = { t: 'user', uuid, ...(item.cid ? { cid: item.cid } : {}), text: item.text, images: item.images.map((i) => i.url), files: (item.files || []).map((f) => ({ name: f.name, url: f.url, pages: f.pages })), midTurn: live.working || undefined, command: (!item.qt && /^\/[\w:-]+/.test(item.text || '')) || undefined, ...(item.src ? { src: item.src, ...(item.srcChats ? { srcChats: item.srcChats } : {}) } : {}), ...(item.qt ? { qt: item.qt } : {}) }; if (live.working) trackMidTurn(live, uev, item); v.emit(uev); // into a running turn: its `delivery` state follows (lib/msg-delivery.mjs)
			this.store.upsertSession(v.id, { seenAt: Date.now(), lastUserAt: Date.now(), archived: false, ...(item.src ? { inj: injRemember(this.store.session(v.id)?.inj, uuid, item) } : {}), ...(item.qt ? { qts: qtRemember(this.store.session(v.id)?.qts, uuid, item.qt) } : {}) });
			if (!live.spoke) (live.unanswered ||= []).push(item); if (keepsSent(live)) (live.unsent ||= []).push({ content, uuid, item }); // unsent: sent again to a fresh process when the transcript is missing (lib/fresh-start.mjs)
			live.send(content, uuid);
		} finally { v.starting = false; }
	}

	// Send the oldest waiting message of this session, if the session and the cap allow it.
	drain(v) {
		if (this.stopping) return; // shutting down: processes put to sleep must not hand queued messages to new ones; the queue is saved and restored at boot
		if (v.live?.working || v.starting || v.switching || v.moving) return;
		// while a deploy waits to restart, only a message he chose to send anyway (`now`, see unqueue()) goes out, ahead of the rest
		const held = this.restartBlocks(v);
		const next = (held && v.queued.find((q) => q.now && q.reason !== UNSENT.held)) || v.queued.find((q) => q.reason !== UNSENT.held);
		if (!next) return;
		if (held && !next.now) { if (next.reason !== UNSENT.restart) { next.reason = UNSENT.restart; v.saveQueue(); v.pushStatus(); } return; }
		if (this.working() >= MAX_WORKING) { if (next.reason !== UNSENT.slot) { next.reason = UNSENT.slot; v.saveQueue(); v.pushStatus(); } return; }
		v.queued.splice(v.queued.indexOf(next), 1); v.saveQueue();
		this.deliver(v, next).catch((e) => { v.emit({ t: 'error', text: e.message }); next.reason = UNSENT.held; v.queued.unshift(next); v.saveQueue(); v.pushStatus(); });
	}

	// ✕ on a chip removes it; ↑ on a held chip sends it (behind anything already waiting)
	// Stop the background copy (`claude stop <id>`, transcript kept), then send whatever was given back.
	async takeover(v) {
		this.guard(v);
		// async (architecture review, 2026-11-25): up to 30 s must not sit on the event loop
		const r = await claudeExec(['stop', v.id.slice(0, 8)], { env: accountEnv(v.account), host: onHost(v) }); // host mode: the host's claude (lib/runner.mjs)
		const out = `${r.stdout || ''}${r.stderr || ''}`.trim();
		if (r.code !== 0 && !/not (found|running)|no (such|background)/i.test(out)) throw Object.assign(new Error(`Could not stop the background session: ${out || r.error?.message || 'exit ' + r.code}`), { status: 409 });
		v.emit({ t: 'note', text: 'Took the session over from the background copy.' });
		for (const q of v.queued) if (q.reason === UNSENT.held) q.reason = UNSENT.after;
		v.saveQueue(); v.pushStatus();
		this.drain(v);
		return out;
	}

	/* Enter on an empty message box pushes the oldest waiting message (Ben, 2026-11-17: "a second enter key push the top queued
	   message"): into the running turn as a mid-turn message when Claude is working, else it goes first in line (a restart chip
	   as "send anyway", a slot chip still waits for the limit). */
	async push(v, itemId) {
		const i = itemId ? v.queued.findIndex((q) => q.id === itemId) : 0; const item = v.queued[i];
		if (!item) throw Object.assign(new Error('nothing queued'), { status: 404 });
		if (v.live?.working && !v.starting) { v.queued.splice(i, 1); item.reason = null; v.saveQueue(); v.pushStatus(); try { await this.deliver(v, item); } catch (e) { item.reason = UNSENT.held; v.queued.unshift(item); v.saveQueue(); v.pushStatus(); throw e; } return { sent: true }; }
		if (item.reason === UNSENT.restart && this.restartBlocks(v)) this.unqueue(v, item.id, true, true);
		else { if (item.reason === UNSENT.held) item.reason = UNSENT.after; v.queued.unshift(...v.queued.splice(i, 1)); v.saveQueue(); v.pushStatus(); this.drain(v); }
		const sent = !v.queued.includes(item); return { sent, reason: sent ? null : item.reason }; // still waiting: why (slot, restart, after)
	}
	unqueue(v, itemId, send, anyway = false) {
		const i = v.queued.findIndex((q) => q.id === itemId); if (i < 0) return;
		if (send && anyway && this.restartBlocks(v)) {
			// "send it anyway" on a chip that waits for the update restart (Ben, 2026-11-17): the turn starts now and the deploy,
			// which restarts only when /healthz shows nothing busy, waits for it like for any other running work. Not once the
			// deploy has stopped waiting and is installing (`going` in restart-pending.json): that turn would be cut seconds later.
			if (this.restartGoing()) throw Object.assign(new Error('build is restarting right now. This message goes out by itself in a moment.'), { status: 409 });
			v.queued[i].now = true; v.queued[i].reason = UNSENT.after;
		} else if (send) { v.queued[i].reason = this.restartBlocks(v) ? UNSENT.restart : UNSENT.after; v.queued.push(...v.queued.splice(i, 1)); } else v.queued.splice(i, 1);
		v.saveQueue(); v.pushStatus();
		if (send) this.drain(v);
	}

	// After a new Claude login (lib/login.mjs). Whether a running process notices new credentials on disk
	// was not something that could be tried without breaking the real login, so the ones with nothing to
	// lose are put to sleep and wake on the new one for certain. Busy ones, and anything with background
	// work, are left alone, as everywhere else.
	restIdle() { for (const v of this.views.values()) { const l = v.live; if (l && !busyWhy(l, { deep: true }) && !v.queued.length) l.sleep('idle'); } }

	/* ----- deploys wait for the work: lib/restart-hold.mjs (the long note is there) ----- */
	watchRestart(...a) { return RH.watchRestart(this, ...a); }
	restartHeld(...a) { return RH.restartHeld(this, ...a); }
	restartBlocks(...a) { return RH.restartBlocks(this, ...a); }
	setRestartHold(...a) { return RH.setRestartHold(this, ...a); }
	restartGoing(...a) { return RH.restartGoing(this, ...a); }
	restartPing(...a) { return RH.restartPing(this, ...a); }
	restartInfo(...a) { return RH.restartInfo(this, ...a); }
	restartNow(...a) { return RH.restartNow(this, ...a); }
	halt(...a) { return RH.halt(this, ...a); }
	releaseRestart(...a) { return RH.releaseRestart(this, ...a); }
	resumeAfterRestart(...a) { return RH.resumeAfterRestart(this, ...a); }
	get feedSubs() { return this.feed.subs; }
	// not busyWhy(): lists every reason at once and counts a chat that is still starting
	// what a restart would cut short: a running turn, a question or approval waiting for an answer, background tasks (killed with the process)
	busy() {
		const out = [];
		for (const v of this.views.values()) {
			const l = v.live, why = [];
			if (v.starting || l?.working) why.push('working');
			if (l?.pending.size) why.push('waiting for an answer');
			const work = l ? workTasks(l).length : 0; if (work) why.push(`${work} background task(s)`); // not monitors: a deploy goes ahead and stops them (issue #127)
			if (why.length) out.push({ id: v.id, title: v.status?.()?.title || null, why: why.join(', ') });
		}
		return RH.meetingsBusy(this, out); // and a meeting being recorded (a restart reloads its page: the capture stops)
	}

	releaseSlots() { for (const v of this.views.values()) { if (this.working() >= MAX_WORKING) return; this.drain(v); } }

	saveUpload(sessionId, img, i) {
		const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' }[img.mediaType];
		if (!ext) throw Object.assign(new Error('Only PNG, JPEG, WebP and GIF images are supported.'), { status: 415 });
		const dir = path.join(this.dataDir, 'uploads', sessionId);
		mkdirSync(dir, { recursive: true });
		const name = `${Date.now().toString(36)}-${i}.${ext}`;
		writeFileSync(path.join(dir, name), Buffer.from(img.data, 'base64'));
		return { mediaType: img.mediaType, data: img.data, url: `/uploads/${sessionId}/${name}` };
	}

	async saveFile(sessionId, f, i) {
		const buf = Buffer.from(f.data, 'base64');
		// a PDF is whatever starts like one; anything else is stored as it came, under its own extension (never run, never parsed here)
		const pdf = buf.subarray(0, 5).equals(Buffer.from('%PDF-'));
		if (f.mediaType === 'application/pdf' && !pdf) throw Object.assign(new Error(`${f.name || 'That file'} is not a PDF.`), { status: 415 });
		if (buf.length > MAX_PDF) throw Object.assign(new Error(`${f.name || 'That file'} is over 20 MB.`), { status: 413 });
		const dir = path.join(this.dataDir, 'uploads', sessionId);
		mkdirSync(dir, { recursive: true });
		const name = `${Date.now().toString(36)}-${i}-${safeName(f.name, pdf)}`;
		if (!pdf) { const abs = path.join(dir, name); writeFileSync(abs, buf); return { name: String(f.name || 'file').replace(/[\p{Cc}]/gu, '').slice(0, 120) || 'file', mediaType: String(f.mediaType || 'application/octet-stream').slice(0, 100), url: `/uploads/${sessionId}/${name}`, path: abs, pages: null, size: buf.length }; }
		const abs = path.join(dir, name);
		writeFileSync(abs, buf);
		let pages = null; // poppler's pdfinfo, when the box has it: the chip says "12 pages" and Claude knows to read a few at a time
		try { const r = await execFileP('pdfinfo', [abs], { encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL' }); const m = /^Pages:\s+(\d+)/m.exec(r.stdout || ''); if (m) pages = Number(m[1]); } catch {}
		return { name: String(f.name || 'document.pdf').replace(/[\p{Cc}]/gu, '').slice(0, 120) || 'document.pdf', mediaType: 'application/pdf', url: `/uploads/${sessionId}/${name}`, path: abs, pages };
	}

	/* ----- session controls ----- */
	async setModel(v, model) {
		if (v.live && switchLater(this, v, model)) return; if (v.live) { try { await v.live.q.setModel(model); } catch (err) { throw Object.assign(new Error(`That model is not available: ${String(err?.message || err).slice(0, 200)}`), { status: 409 }); } v.live.model = model; if (this.store.session(v.id)?.ultracode) await v.live.q.applyFlagSettings({ ultracode: true }).catch((err) => { this.store.upsertSession(v.id, { ultracode: null }); v.emit({ t: 'note', text: `Ultracode is off: ${model} did not take it (${String(err?.message || err).slice(0, 120)}).` }, { store: false }); }); }
		this.store.upsertSession(v.id, { model: model === 'default' ? null : model }); v.pushStatus(); // stored only once the live process has accepted it; Default = no pin, so the session follows Claude Code's default as it changes
	}
	// Reasoning effort (Ben, 2026-11-16). applyFlagSettings({effortLevel}) changes a live process at once, null = the model's own default.
	async setEffort(v, effort) {
		const level = effort === 'default' ? null : effort;
		if (level && !EFFORTS.includes(level)) throw Object.assign(new Error('bad effort'), { status: 400 });
		// an effortLevel sent without the ultracode key turns ultracode off (SDK): send both while it is on
		if (v.live) { try { await v.live.q.applyFlagSettings({ effortLevel: level, ...(this.store.session(v.id)?.ultracode ? { ultracode: true } : {}) }); } catch (err) { throw Object.assign(new Error(`That effort is not available: ${String(err?.message || err).slice(0, 200)}`), { status: 409 }); } }
		this.store.upsertSession(v.id, { effort: level }); v.pushStatus();
	}
	/* Ultracode (Ben, 2026-11-17: "is there ultracode?"): Claude Code's standing workflow orchestration, a session-scoped flag setting
	   that keeps the effort level. A live process takes it through applyFlagSettings({ultracode}); a sleeping one gets
	   options.settings.ultracode at its next start. Needs a model that supports it: a refusal comes back as a 409. */
	async setUltracode(v, on) {
		if (v.live) { try { await v.live.q.applyFlagSettings({ ultracode: Boolean(on) }); } catch (err) { throw Object.assign(new Error(`Ultracode is not available: ${String(err?.message || err).slice(0, 200)}`), { status: 409 }); } }
		this.store.upsertSession(v.id, { ultracode: on ? true : null }); v.pushStatus();
	}
	async setMode(v, mode) {
		const cur = v.live?.mode || this.store.session(v.id)?.mode || 'bypassPermissions';
		if (v.live) {
			try { await v.live.q.setPermissionMode(mode); } catch (err) { throw Object.assign(new Error(`That mode is not available here: ${String(err?.message || err).replace(/^Error:\s*/, '').slice(0, 200)}`), { status: 409 }); }
			v.live.mode = mode; if (mode !== 'plan') v.live.lastNonPlan = mode;
		}
		if (mode === 'plan' && cur !== 'plan') this.store.upsertSession(v.id, { modeBeforePlan: cur });
		this.store.upsertSession(v.id, { mode });
		v.pushStatus();
	}
	// /rename with no name: Haiku sums the whole chat up as a title (lib/autoname.mjs), then it is a rename like any other
	async autoName(v) {
		this.guard(v);
		const file = await transcriptFileOf(this, v); // a machine's chat: build's copy, brought up to date (lib/transcript-file.mjs)
		if (!file) throw Object.assign(new Error('There is nothing in this chat to name it by yet.'), { status: 409 });
		const stale = staleCheck(this, v, file);
		const title = await nameChat(file, { env: accountEnv(v.account), cwd: HOME, current: this.store.session(v.id)?.title || v.status().title || null, project: folderOf(v.cwd, HOME) });
		// renamed by hand (or by another /rename) while the model was thinking, or while the rename was being written: that name stands
		if (stale(false) || !(await this.rename(v, title, { stale }))) return { title: this.store.session(v.id)?.title || title, superseded: true };
		return { title };
	}
	// get_chat_summary: Haiku sums the chat up in a paragraph or a few bullets (lib/autoname.mjs). Read-only. Kept per transcript
	// size + mtime + focus, so asking again about a chat that has not moved costs nothing.
	async summarize(v, { focus } = {}) {
		this.guard(v);
		const file = await transcriptFileOf(this, v);
		if (!file) throw Object.assign(new Error('There is nothing in this chat to summarize yet.'), { status: 409 }); refuseGuarded(this.store, v.id); // before any model reads it
		let st; try { st = statSync(file); } catch { throw Object.assign(new Error('There is nothing in this chat to summarize yet.'), { status: 409 }); }
		focus = String(focus || '').trim().slice(0, 500);
		const key = `${v.id}|${st.size}|${st.mtimeMs}|${focus}`;
		const cache = (this.summaries ||= new Map());
		if (cache.has(key)) return { ...(await cache.get(key)), cached: true };
		const title = this.store.session(v.id)?.title || v.status().title || null;
		// each uncached call is a claude process inside build.service's memory cap: at most 2 at once, the rest wait their turn
		const p = sumSlot(() => summarizeChat(file, { env: accountEnv(v.account), cwd: HOME, title, focus })).then((r) => ({ ...r, title, upTo: new Date(st.mtimeMs).toISOString() }));
		// the newest whole-chat summary (no focus) also rides on the chat's list row, for buildctl list_chats (in memory only)
		if (!focus) p.then((r) => { if (r?.summary) (this.lastSummary ||= new Map()).set(v.id, { text: r.summary, upTo: r.upTo }); }, () => {});
		cache.set(key, p); p.catch(() => cache.delete(key));
		while (cache.size > 50) cache.delete(cache.keys().next().value);
		return p;
	}
	async rename(v, title, { stale } = {}) {
		this.guard(v); // before the first message there is no transcript to rename yet: keep the name, apply it after the first turn
		return queuedRename(this, v, { stale, write: () => this.sdk(v, (o) => renameSession(v.id, title, o)).catch((e) => { if (!/not found/i.test(String(e?.message))) throw e; }),
			done: () => { this.store.upsertSession(v.id, { title, titleByUser: true, titleAuto: false }); this.listCache = this.listing = null; v.pushStatus(); mirrorAgentName(v.id, v.cwd, v.account, title); } });
	}

	// Find one of Sean's messages in the transcript by its id, and the entry just before it
	// (the point to resume from). A message from before a compaction is no longer in the
	// active chain, and slash commands are not stored as messages at all: both are refused.
	async point(v, userUuid) {
		const msgs = await this.sdk(v, (o) => getSessionMessages(v.id, o));
		const i = msgs.findIndex((m) => m.uuid === userUuid);
		if (i < 0 || ownText(msgs[i]) === null) throw Object.assign(new Error('That message cannot be gone back to: it is from before the conversation was compacted, or it was a command.'), { status: 409 });
		return { userUuid, keepUuid: i > 0 ? msgs[i - 1].uuid : null, text: qtBody(ownText(msgs[i]) || ''), kept: msgs.slice(0, i), at: Date.parse(msgs[i].timestamp) }; // rewind puts his words back in the box, not a Quick thought's wrapper
	}

	/* Move a conversation to another folder and/or account (Ben, 2026-11-16). A conversation is one transcript,
	   <account dir>/projects/<cwd with non-alphanumerics as ->/<id>.jsonl, plus a folder of the same name beside it (subagent
	   transcripts, saved tool results). Moving = the session asleep, both moved under the new account and folder, the lines' own
	   "cwd" rewritten when the folder changes (Claude Code goes back to the recorded directory on resume), and build's record
	   updated. Claude is told with the next message (meta.movedNote, like CONVO_BRIEF). Never while Claude is busy. */
	async move(v, { cwd, account, by = 'user', queued = false, prepare = null } = {}) {
		this.guard(v); const far = isRemote(v.machine) ? this.machineOf(v) : null; if (far && account && account !== v.account) throw Object.assign(new Error('A chat on another machine runs on that machine\'s own Claude login, so it cannot move to another account.'), { status: 409 }); // a paired machine: the agent moves it there (moveSession)
		const to = this.moveTarget(v, { cwd, account });
		if (to.cwd === v.cwd && to.account === v.account) return { id: v.id, ...to, moved: false };
		if (!this.movable(v)) throw Object.assign(new Error('Claude is still busy in this session. Stop it first, then move it.'), { status: 409 });
		// a move build carries out itself (moveSoon) keeps the waiting messages: they live in build, keyed by the id, and go out after it
		if (!queued && v.queued?.length) throw Object.assign(new Error('This session has messages waiting to be sent. Send or remove them first.'), { status: 409 });
		await prepare?.(); await v.live?.sleep('idle'); // prepare: a new folder (lib/folders.mjs), made only now that the move goes ahead
		const from = { cwd: v.cwd, account: v.account }, planned = this.store.session(v.id)?.pendingMove?.at; // a plan made while this runs survives it
		const projectsOf = (a) => path.join(acctDir(a) || path.join(HOME, '.claude'), 'projects');
		const src = far ? 'remote' : transcriptPath(v.id, from.cwd, from.account); if (!far && to.account === DEFAULT_ACCOUNT) await this.hostHistory.ensure(to.cwd);
		const destDir = path.join(projectsOf(to.account), to.cwd.replace(/[^a-zA-Z0-9]/g, '-')), dest = path.join(destDir, `${v.id}.jsonl`);
		if (far) { if (to.cwd !== from.cwd) await far.moveSession(v.id, from.cwd, to.cwd); } else if (src && src !== dest) {
			if (existsSync(dest)) throw Object.assign(new Error('A conversation with this id is already there.'), { status: 409 });
			mkdirSync(destDir, { recursive: true });
			if (to.cwd !== from.cwd) {
				// line by line (transcripts reach tens of MB): only a "cwd" that is exactly the old folder changes
				const a = `"cwd":${JSON.stringify(from.cwd)}`, b = `"cwd":${JSON.stringify(to.cwd)}`, tmp = dest + '.moving', w = hostCwd(from.cwd), aw = w && `"cwd":${JSON.stringify(w)}`; // aw: the same folder as a Windows host's lines spell it (lib/host-history.mjs)
				try {
					await new Promise((resolve, reject) => {
						const out = createWriteStream(tmp), rl = createInterface({ input: createReadStream(src), crlfDelay: Infinity });
						out.on('error', reject); rl.on('error', reject);
						rl.on('line', (line) => { if (!out.write((aw ? line.split(aw).join(b) : line).split(a).join(b) + '\n')) { rl.pause(); out.once('drain', () => rl.resume()); } });
						rl.on('close', () => out.end(resolve));
					});
					renameSync(tmp, dest); unlinkSync(src);
				} catch (e) { try { rmSync(tmp, { force: true }); } catch {} throw e; }
			} else moveSync(src, dest);
			const side = path.join(path.dirname(src), v.id);
			if (existsSync(side) && !existsSync(path.join(destDir, v.id))) moveSync(side, path.join(destDir, v.id));
			// rewind's saved file versions are kept per account
			if (to.account !== from.account) { const fh = (a) => path.join(acctDir(a) || path.join(HOME, '.claude'), 'file-history', v.id); try { if (existsSync(fh(from.account)) && !existsSync(fh(to.account))) { mkdirSync(path.dirname(fh(to.account)), { recursive: true }); moveSync(fh(from.account), fh(to.account)); } } catch (e) { console.error('move: file-history', v.id, e.message); } }
		}
		const what = [to.cwd !== from.cwd ? `its working folder is now ${to.cwd} (it was ${from.cwd}); earlier messages may name paths under the old folder` : null, to.account !== from.account ? 'it now runs under a different Claude account, so memory and settings may differ' : null].filter(Boolean).join(', and ');
		const who = by === 'self' ? 'at its own request (the move_chat tool)' : by === 'chat' ? 'by another build chat (the move_chat tool)' : 'by the user';
		this.store.upsertSession(v.id, { cwd: to.cwd, account: to.account, origin: this.store.session(v.id)?.origin || 'adopted', pendingMove: this.store.session(v.id)?.pendingMove?.at === planned ? null : this.store.session(v.id).pendingMove, meetingProject: undefined, movedNote: src ? `<system-reminder>This conversation was moved ${who}: ${what}. Its history is unchanged. No project's memory or files were moved or changed; ask ${USER_NAME} (a question card) before copying notes into this project's memory or moving any files.</system-reminder>` : null });
		v.cwd = to.cwd; v.account = to.account;
		this.pathMemo?.delete(v.id); this.previewCache?.delete(v.id); this.listCache = this.listing = null;
		v.pushStatus(); this.pingFeed();
		return { id: v.id, ...to, moved: true };
	}

	moveTarget(v, { cwd, account } = {}) {
		const to = { cwd: cwd || v.cwd, account: account || v.account };
		if (!ACCOUNTS.some((a) => a.name === to.account)) throw Object.assign(new Error('unknown account'), { status: 400 });
		if (this.mayRun && !isRemote(v.machine) && !this.mayRun(to.cwd)) throw Object.assign(new Error('This instance may only run sessions inside its scratch folder.'), { status: 403 }); // a paired machine's folder: checked there (moveSession)
		return to;
	}
	movable(v) { return !v.starting && !busyWhy(v.live, { deep: true }); }

	/* A move asked for with move_chat (Ben, 2026-11-19, task board: "Chats should be able to move their build project via a tool
	   call"). The chat calling it is in the middle of a turn, and move() never runs under a working process, so it is kept as
	   meta `pendingMove` {cwd, account, by, at} (survives a restart) and carried out by settleMove() as soon as nothing runs:
	   the end of the turn (afterTurn), a sweep, or before the next message is delivered. An idle chat moves at once; its waiting
	   messages stay queued and go out after it. `cancel` drops a move that has not happened yet. */
	async moveSoon(v, { cwd, account, by = 'chat', cancel = false, prepare = null } = {}) {
		this.guard(v);
		const had = this.store.session(v.id)?.pendingMove;
		if (cancel) {
			if (had) { this.setPending(v, null); v.emit({ t: 'note', text: 'The planned move was cancelled.' }); }
			return { id: v.id, cwd: v.cwd, account: v.account, moved: false, cancelled: Boolean(had) };
		}
		const to = this.moveTarget(v, { cwd, account });
		if (to.cwd === v.cwd && to.account === v.account) { if (had) this.setPending(v, null); return { id: v.id, ...to, moved: false, ...(had ? { cancelled: true } : {}) }; }
		await prepare?.(); this.setPending(v, { ...to, by, at: Date.now() }); // a new folder: made once the plan passed its checks
		if (!v.moving && this.movable(v)) { const r = await this.settleMove(v); if (r?.error) throw r.error; if (r) return r; }
		v.emit({ t: 'note', text: `This chat moves to ${to.cwd}${to.account !== v.account ? ` (${to.account} account)` : ''} when its current work ends.` });
		return { id: v.id, ...to, moved: false, pending: true };
	}

	setPending(v, pm) { this.store.upsertSession(v.id, { pendingMove: pm }); this.listCache = this.listing = null; v.pushStatus(); } // the sidebar row and the sheet carry it
	// Carry out a pending move if nothing runs now; the promise of a move in progress; null when there is nothing to do yet.
	settleMove(v, { drain = true } = {}) {
		if (v.moving) return v.moving;
		const pm = this.store.session(v.id)?.pendingMove;
		if (!pm || !this.movable(v)) return null;
		const from = v.cwd, fromAcct = v.account;
		v.moving = this.move(v, { cwd: pm.cwd, account: pm.account, by: pm.by, queued: true })
			.then((r) => { if (r.moved) v.emit({ t: 'note', text: `Moved this chat from ${from}${r.account !== fromAcct ? ` (${fromAcct})` : ''} to ${r.cwd}${r.account !== fromAcct ? ` (${r.account})` : ''}.` }); return r; })
			.catch((e) => { this.setPending(v, null); v.emit({ t: 'error', text: `The planned move to ${pm.cwd} failed: ${e.message}` }); return { id: v.id, moved: false, error: e }; })
			.finally(() => { v.moving = null; v.pushStatus(); if (drain) this.drain(v); });
		return v.moving;
	}

	/* Branches (Ben, 2026-11-19: "rewinding should create a branch rather than discard the later messages"). A branch is an
	   ordinary session made by forkSession at a message, with meta `parentId` (the chat it came from), `forkedAt` (how many of
	   the parent's user messages came before the point: the branch's own first new message is number `forkedAt`) and `family`
	   (the id of the family's first chat). Counting messages instead of ids, because a fork's copied messages get new ids.
	   branches() answers, for the open chat, which messages are branch points and who shares each. */
	userCount(v, uuid) {
		const users = v.events.filter((e) => e.t === 'user');
		const i = users.findIndex((e) => e.uuid === uuid);
		return i < 0 ? -1 : i;
	}

	async fork(v, { userUuid, kind = 'fork', title: named = '', meta: extra = null } = {}) { // kind 'side': a side chat (lib/sidechats.mjs), no branch family, `extra` = its store meta
		this.guard(v); refuseGuarded(this.store, v.id);
		if (!(await this.sdk(v, (o) => getSessionInfo(v.id, o)).catch(() => null))) throw Object.assign(new Error('There is nothing to fork yet. Send a first message.'), { status: 409 });
		const at = userUuid ? await this.point(v, userUuid) : null;
		if (at && !at.keepUuid && kind === 'fork') throw Object.assign(new Error('That is the first message. Start a new session instead.'), { status: 400 });
		const meta = this.store.session(v.id) || {};
		const family = meta.family || v.id;
		const total = Math.max(1, Object.values(this.store.data.sessions).filter((m) => m.family === family).length); // chats in the family so far, this one included
		const base = (meta.title || v.sdkTitle || 'Session').replace(/ \((fork|branch)( \d+)?\)$/, '');
		const title = named || (kind === 'branch' ? `${base} (branch ${total + 1})` : `${base} (fork)`);
		const forkedAt = at ? this.userCount(v, userUuid) : v.events.filter((e) => e.t === 'user').length;
		if (forkedAt < 0) throw Object.assign(new Error('That message is not in this chat\'s loaded history. Reopen the chat and try again.'), { status: 409 });
		let id, autoHue = null;
		if (at && !at.keepUuid) { // the first message: nothing before it to copy, the branch starts empty
			const nv = await this.create({ cwd: v.cwd, account: v.account, machine: v.machine }); id = nv.id; // on the same machine
		} else {
			const res = await this.sdk(v, (o) => forkSession(v.id, { ...o, title, ...(at ? { upToMessageId: at.keepUuid } : {}) }));
			id = res.sessionId; if (kind !== 'side') autoHue = this.newHue(id); // a side chat is in no list: no colour from the bag
		}
		const side = kind === 'side'; this.store.upsertSession(id, { cwd: v.cwd, account: v.account, ...(isRemote(v.machine) ? { machine: v.machine } : {}), origin: 'build', title, createdAt: Date.now(), lastUserAt: Date.now(), seenAt: Date.now(), model: meta.model, effort: meta.effort, ran: meta.ran, mode: meta.mode, ...(side ? {} : { parentId: v.id, forkedAt, family }), costTotal: side ? null : meta.costTotal || null, ...(autoHue != null ? { autoHue } : {}), ...extra }); // a side chat is no branch: no parentId/family, so branches() never counts it
		if (!meta.family && !side) this.store.upsertSession(v.id, { family });
		this.listCache = this.listing = null; this.pingFeed();
		return { id, text: at?.text || '', forkedAt };
	}

	// Rewind that keeps the old messages: the later part stays in this chat, the branch is a new chat that stops just before the message.
	async branch(v, { userUuid, files }) {
		this.guard(v);
		// not busyWhy(): a rewind also counts a starting process and queued messages, but not pending questions or background tasks
		if (v.live?.working || v.starting || v.queued?.length) throw Object.assign(new Error('Stop Claude first, then rewind.'), { status: 409 });
		const at = await this.point(v, userUuid);
		const r = await this.fork(v, { userUuid, kind: 'branch' }); // first: a failed fork must not leave the files rewound
		let fileResult = null;
		if (files) { const live = await this.ensureLive(v); fileResult = await live.q.rewindFiles(at.userUuid).catch((e) => ({ canRewind: false, error: e.message })); }
		return { id: r.id, text: at.text, fileResult, fresh: !at.keepUuid, branch: true };
	}

	// The chats that share a history with this one, and the messages where they split.
	async branches(v) {
		const sessions = this.store.data.sessions;
		const family = this.store.session(v.id)?.family || v.id;
		const members = Object.entries(sessions).filter(([id, m]) => m.family === family || id === family).map(([id, m]) => ({ id, title: m.title || 'Session', parentId: m.parentId || null, forkedAt: m.forkedAt ?? null, at: m.createdAt || 0 }));
		const byId = new Map(members.map((m) => [m.id, m]));
		const users = v.events.filter((e) => e.t === 'user');
		const groups = new Map(); // `${parent}:${k}` -> [parent, ...children]
		for (const m of members) {
			if (!m.parentId || m.forkedAt == null || !byId.has(m.parentId)) continue;
			const key = `${m.parentId}:${m.forkedAt}`;
			if (!groups.has(key)) groups.set(key, { k: m.forkedAt, ids: [m.parentId] });
			groups.get(key).ids.push(m.id);
		}
		const points = [];
		for (const g of groups.values()) {
			if (!g.ids.includes(v.id)) continue;
			const [parent, ...kids] = g.ids; kids.sort((a, b) => byId.get(a).at - byId.get(b).at);
			points.push({ k: g.k, uuid: users[g.k]?.uuid || null, members: [parent, ...kids].map((id) => ({ id, title: byId.get(id).title })) });
		}
		points.sort((a, b) => a.k - b.k);
		return { here: v.id, family, points };
	}

	// Go back in the conversation, like /rewind in the terminal: everything from Sean's
	// Nth message on leaves the active branch (the transcript file keeps it). Optionally
	// puts files back the way they were at that message.
	async rewind(v, { userUuid, files }) {
		this.guard(v);
		if (v.live?.working) throw Object.assign(new Error('Stop Claude first, then rewind.'), { status: 409 });
		const at = await this.point(v, userUuid);
		let fileResult = null;
		if (files) { const live = await this.ensureLive(v); fileResult = await live.q.rewindFiles(at.userUuid).catch((e) => ({ canRewind: false, error: e.message })); }
		if (v.live) await v.live.sleep('idle'); // resolves once the process has exited
		// Sean, 2026-09-30: the first message can be rewound to as well. There is nothing before it to resume
		// from, so the session starts over under the same id (see shelveTranscript).
		const fresh = !at.keepUuid;
		if (fresh) await this.shelveTranscript(v);
		const cut = v.events.findIndex((e) => e.t === 'user' && e.uuid === userUuid);
		if (cut >= 0) v.events = v.events.slice(0, cut);
		if (fresh) { v.events = []; v.sdkTitle = null; v.replayCards.clear(); } withdrawStale(this, v, at.kept, { reason: STALE_REASON, ...(fresh || !at.kept.length ? { since: Number.isFinite(at.at) ? at.at : 0 } : {}) }); // cards the dropped turns posted (lib/stale-cards.mjs)
		v.epoch = randomUUID().slice(0, 8); v.floor = 0; // clients see a new epoch and redraw from scratch
		const meta = this.store.session(v.id) || {};
		// durable: survives eviction and restarts. A fresh start also forgets what the old conversation left in the list row.
		this.store.upsertSession(v.id, fresh ? { resumeAt: null, context: null, preview: '', lastResultAt: null, ...(meta.titleByUser ? {} : { title: null }) } : { resumeAt: at.keepUuid });
		this.listCache = this.listing = null; this.pingFeed();
		for (const res of [...v.subs]) res.end();
		return { text: at.text, fileResult, fresh };
	}

	// Rewinding to the first message leaves nothing to resume from, and Claude Code refuses to start a session
	// whose transcript already exists ("Session ID … is already in use", checked 2026-09-30 on 2.1.274 and
	// 2.1.285). So the transcript (and the folder of subagent transcripts next to it) moves out of
	// ~/.claude/projects into data/rewound/: kept, the way any other rewind keeps its abandoned branch in the
	// file, and the next message starts the same session id over. Same URL, same name if Sean gave it one.
	async shelveTranscript(v) {
		if (v.closing) { await Promise.race([v.closing, new Promise((r) => setTimeout(r, 12_000))]); v.closing = null; } // a live process would recreate the file
		if (isRemote(v.machine)) return this.machineOf(v).shelve(v.id); const src = transcriptPath(v.id, v.cwd, v.account); // a remote chat's transcript is set aside on its machine
		if (!src) return null;
		const dir = path.join(this.dataDir, 'rewound'); mkdirSync(dir, { recursive: true });
		const dest = path.join(dir, `${v.id}.${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`);
		moveSync(src, dest);
		const side = src.slice(0, -'.jsonl'.length);
		if (existsSync(side)) moveSync(side, dest.slice(0, -'.jsonl'.length));
		return dest;
	}

	/* ----- lists ----- */
	// The sidebar's preview line for any session, build's or not (Ben, 2026-11-16: "lazy load but always show").
	// Reads only the tail of each transcript, newest line first; cached by file mtime.
	async previews(ids) {
		const all = await this.sessions(); const byId = new Map(all.map((s) => [s.sessionId, s]));
		this.previewCache ||= new Map();
		const out = {};
		for (const id of ids) {
			const v = this.views.get(id); const live = v && lastText(v); if (live) { out[id] = live; continue; }
			const info = byId.get(id), meta = this.store.session(id) || {};
			const file = transcriptPath(id, meta.cwd || info?.cwd, meta.account || info?.account);
			if (!file) { out[id] = ''; continue; }
			let mtime = 0; try { mtime = statSync(file).mtimeMs; } catch { out[id] = ''; continue; }
			const hit = this.previewCache.get(id); if (hit && hit.mtime === mtime) { out[id] = hit.text; continue; }
			const text = tailPreview(file, meta.inj); this.previewCache.set(id, { mtime, text }); out[id] = text;
		}
		return out;
	}

	// what the sidebar search looks through: every conversation's list row plus its transcript file (kept 3 s: asked per keystroke)
	async searchRows(all) {
		const hit = this.searchCache?.[all ? 'all' : 'main']; if (hit && Date.now() - hit.at < 3000) return hit.rows;
		let rows = await this.list({ scope: 'main', limit: 5000 });
		if (all) rows = rows.concat((await this.list({ scope: 'archive', limit: 5000 })).map((r) => ({ ...r, archivedRow: true })));
		for (const r of rows) r.file = this.pathFor(r.id, r.cwd, r.account) || (isRemote(r.machine) && await this.paired?.get(r.machine)?.searchFile?.(r.id)) || null; // a machine's: its copy here (lib/remote-search.mjs)
		(this.searchCache ||= {})[all ? 'all' : 'main'] = { at: Date.now(), rows };
		return rows;
	}

	// a name chosen in build, unless the transcript was renamed since (Claude Code's /rename): then that one, adopted
	namedTitle(id, meta, info) {
		if (!info?.customTitle || info.customTitle === meta.title) return meta.title;
		const named = userTitle(transcriptPath(id, meta.cwd || info.cwd, meta.account || info.account));
		if (named && named !== meta.title) { this.store.upsertSession(id, { title: named }); return named; }
		return meta.title;
	}

	/* Did this session's transcript stop mid-turn (Ben, 2026-11-17)? True when its last real message is his (a prompt or a tool
	   result: Claude never answered it) or Claude's with a tool call that has no result, and it was written in the last 6 hours
	   (an old chat is not nudged). A process killed by a restart leaves exactly this; a finished turn ends with Claude's text. */
	cutOff(id) {
		const meta = this.store.session(id) || {}, file = this.pathFor(id, meta.cwd, meta.account);
		if (!file) return false;
		let fd; try { const st = statSync(file); if (Date.now() - st.mtimeMs > 6 * 3600_000) return false; fd = openSync(file, 'r');
			const len = Math.min(st.size, 256 << 10), buf = Buffer.alloc(len); readSync(fd, buf, 0, len, st.size - len);
			const lines = buf.toString('utf8').split('\n'); if (len < st.size) lines.shift();
			for (let i = lines.length - 1; i >= 0; i--) {
				if (!lines[i].includes('"message"')) continue;
				let m; try { m = JSON.parse(lines[i]); } catch { continue; }
				if (m.isSidechain || m.isMeta || m.isCompactSummary || !['user', 'assistant'].includes(m.type)) continue;
				const c = m.message?.content;
				// a Stop he pressed leaves "[Request interrupted by user…]": that chat was stopped on purpose, not cut off
				if (m.type === 'user') { const t = typeof c === 'string' ? c : Array.isArray(c) ? c.find((b) => b.type === 'text')?.text : ''; return !(t && /^\s*\[Request interrupted/.test(t)); }
				return Array.isArray(c) && c.some((b) => b.type === 'tool_use');
			}
			return false;
		} catch { return false; } finally { if (fd !== undefined) try { closeSync(fd); } catch {} }
	}
	// does a transcript for this id exist in any account? (lib/wakes.mjs: a chat is only "gone" when this says no and the store has no entry)
	hasTranscript(id) { return ACCOUNTS.some((a) => Boolean(transcriptPath(id, '', a.name))); }
	pathFor(id, cwd, account) { // transcriptPath with a per-session memo: its fallback scans every project folder
		this.pathMemo ||= new Map();
		const hit = this.pathMemo.get(id); if (hit && existsSync(hit)) return hit;
		const p = transcriptPath(id, cwd, account); if (p) this.pathMemo.set(id, p); return p;
	}

	async sessions() {
		if (this.listCache && Date.now() - this.listCache.at < LIST_CACHE_MS) return this.listCache.list;
		// concurrent callers share the scan in flight (architecture review, 2026-11-25)
		if (this.listing) return this.listing; // (an invalidation drops it, so a scan that began before a rename is not shared after it)
		const run = (async () => {
			const list = [];
			for (const a of ACCOUNTS) for (const s of await (this.index ? this.index.rows(a.name, (fn) => inAccount(a.name, fn)) : inAccount(a.name, () => listSessions())).catch(() => [])) list.push({ ...s, ...(s.cwd ? { cwd: mapCwd(s.cwd) } : {}), ...(s.firstPrompt || s.summary ? { firstPrompt: qtFlat(s.firstPrompt), summary: qtFlat(s.summary) } : {}), account: a.name }); if (this.paired?.rows) { const here = new Set(list.map((x) => x.sessionId)); for (const s of await this.paired.rows(DEFAULT_ACCOUNT).catch(() => [])) if (!here.has(s.sessionId)) list.push({ ...s, ...(s.firstPrompt || s.summary ? { firstPrompt: qtFlat(s.firstPrompt), summary: qtFlat(s.summary) } : {}) }); } // paired machines' chats, `machine` on each (lib/remote-machine.mjs); a session this computer also has stays this computer's // qtFlat: a Quick thought's title is his words, not its wrapper
			if (this.listing === run) this.listCache = { at: Date.now(), list };
			return list;
		})().finally(() => { if (this.listing === run) this.listing = null; });
		return (this.listing = run);
	}

	async list({ scope = 'main', q = '', project = '', account = '', limit = 60, jobs = 0 } = {}) {
		const all = await this.sessions();
		const byId = new Map(all.map((s) => [s.sessionId, s]));
		const now = Date.now();
		const rows = [];
		const storeHasChats = Object.values(this.store.data.sessions).some((m) => m?.origin); // see jobOf
		const push = (id, info, meta) => {
			const v = this.views.get(id); if (meta && !meta.machine && isRemote(info?.machine)) this.adoptMachine(id, info.machine, v); // a found chat on a paired machine: its machine is kept (lib/machine-adopt.mjs)
			const cwd = meta?.cwd || info?.cwd || '';
			// the last real message, not the file's mtime: Claude Code appends bookkeeping (cost-state when a process exits,
			// session-owner/bridge-session from Remote Control) that bumped idle chats to the top (Ben, 2026-11-16, sec-audit)
			const msgAt = lastMessageAt(this.pathFor(id, cwd, meta?.account || info?.account));
			// messages waiting to go out (a free slot, the update restart, not sent): shown on the row, and they count as activity,
			// so a chat he just wrote to is at the top of Recent even though nothing reached its transcript yet (Ben, 2026-11-17)
			const waiting = v ? v.queued : meta?.queued || [], job = jobOf(info, this.store.data.sessions[id], cwd, storeHasChats);
			const last = Math.max(msgAt ?? info?.lastModified ?? 0, meta?.lastUserAt || 0, meta?.origin === 'build' ? meta?.createdAt || 0 : 0, ...waiting.map((q) => q.at || 0)); // createdAt only for chats build started: an entry made when build first saw a chat (a newly paired machine's) is stamped then
			rows.push({
				id, cwd, account: meta?.account || info?.account || DEFAULT_ACCOUNT, project: projectName(cwd), app: isAppSession(id), ...((m) => (m ? { machine: m.id, machineName: m.label, offline: !m.online, ...(m.foreignAccount ? { foreignAccount: m.foreignAccount } : {}) } : {}))(isRemote(meta?.machine || info?.machine) ? this.machineOf({ machine: meta?.machine || info?.machine }) : null), // a chat on a paired machine (docs/dev/remote-machines.md)
				// App sessions keep their claude.ai title on claude.ai only; the SDK's summary then falls back to the LAST prompt,
				// which changes every turn. The first prompt is stable and recognisable (Ben, 2026-11-06).
				title: jobTitle(meta?.titleByUser ? null : job, info, (meta?.titleByUser && this.namedTitle(id, meta, info)) || info?.customTitle || (isAppSession(id) ? info?.firstPrompt || info?.summary : meta?.title || info?.summary || info?.firstPrompt) || 'New chat'),
				firstPrompt: info?.firstPrompt || '', last, createdAt: info?.createdAt || meta?.createdAt || last,
				// a spare login or API key is paying for this chat's process right now (failover; Ben, 2026-11-18: "add an indicator")
				payer: v?.live && isSpare(v.live.payer) ? spareName(v.live.payer) : null, payerKind: v?.live && isSpare(v.live.payer) ? this.spares.kindOf(v.live.payer) : null, apiSpent: meta?.apiSpent > 0 ? meta.apiSpent : null, // US$ on API keys (js/apicost.js)
				state: v?.live ? v.live.state() : 'asleep', bg: v?.live ? v.live.taskList().filter((t) => t.background || (t.type && t.type !== 'local_bash')).length : 0,
				asks: this.openAsks(id), ...(this.wakes ? this.wakes.row(id) : { wakes: 0 }), queued: waiting.length, queuedWhy: waiting.length ? (waiting.every((q) => q.reason === UNSENT.held) ? UNSENT.held : (waiting.find((q) => q.reason !== UNSENT.held).reason || UNSENT.after)) : null,
				unread: Boolean(meta?.lastResultAt && meta.lastResultAt > (meta.seenAt || 0)), pendingMove: pendingOf(meta?.pendingMove),
				notify: ['all', 'asks', 'off'].includes(meta?.notify) ? meta.notify : null, muted: (meta?.muteUntil || 0) > Date.now(), // the bell glyph on the row (lib/notify.mjs)
				parentId: meta?.parentId || null, pinned: Boolean(meta?.pinned), section: meta?.section || null, sectOrder: meta?.sectOrder ?? null, mark: markOf(meta), convo: Boolean(meta?.convo), meeting: Boolean(meta?.meeting), concierge: Boolean(meta?.concierge), model: v?.live?.model || meta?.model || meta?.ran || null, context: meta?.context?.percent ?? null,
				preview: (v && lastText(v)) || (hasWords(meta?.preview) ? meta.preview : ''), origin: meta?.origin || 'terminal', job, // the store's entry even for a terminal/headless row (push gets meta = null for those)
				summary: this.lastSummary?.get(id) || null
			});
		};
		for (const [id, meta] of Object.entries(this.store.data.sessions)) {
			if (!meta.origin || meta.meetingOnly || meta.sideOf) continue; // a side chat (lib/sidechats.mjs) is listed under its chat in the files pane only; a meeting host (lib/meeting-host.mjs) is no chat: not in the sidebar, search, board, counts or prefetch, and never aged out below
			const info = byId.get(id);
			if (!info && !meta.lastUserAt && !foundAway(meta) && !this.views.get(id)?.live) { // created, never spoken to
				if (now - (meta.createdAt || 0) > 86400_000) { delete this.store.data.sessions[id]; this.store.saveSoon(); }
				if (now - (meta.createdAt || 0) > 120_000) continue;
			}
			push(id, info, meta);
		}
		for (const info of all) if (!this.store.data.sessions[info.sessionId]?.origin) {
			// Sidecar containers share ~/.claude, so their headless runs land here with a cwd
			// (/work) that does not exist on the host. They are not Sean's conversations.
			if (!info.cwd || !(info.machine || (onNas(info.cwd) ? this.cwdOk.has(info.cwd) : existsSync(info.cwd)))) continue; // a paired machine's folder is checked there, when it starts // image-first sessions have no cwd (see CLAUDE.md)
			push(info.sessionId, info, null);
		}
		// Ben, 2026-11-06: every existing session (terminal, Remote Control, headless, both accounts) is in the main list,
		// newest first; only a hand-archived one leaves it. (Sean's build hid terminal sessions and auto-archived after two weeks.)
		this.pinOrderFix(rows);
		const isMain = (r) => !this.store.session(r.id)?.archived;
		let out = rows.filter((r) => (scope === 'main' ? isMain(r) : !isMain(r)));
		if (scope === 'main') this.archivedCount = rows.length - out.length; // the sidebar's Archived fold shows the count before it loads the rows
		if (project) out = out.filter((r) => r.project === project);
		if (account) out = out.filter((r) => r.account === account);
		if (q) { const needle = q.toLowerCase(); out = out.filter((r) => (r.title + ' ' + r.firstPrompt).toLowerCase().includes(needle)); }
		out.sort((a, b) => (scope === 'main' ? Number(b.pinned) - Number(a.pinned) || (a.pinned ? a.pinOrder - b.pinOrder : 0) : 0) || b.last - a.last); // archived: last activity only, a pin does not float one (Ben, 2026-11-30)
		// job runs (pinned ones count as chats) have their own allowance, so ~170 of them cannot push his chats past `limit`
		if (!jobs) return out.slice(0, limit);
		let nc = 0, nj = 0;
		return out.filter((r) => (r.job && !r.pinned ? nj++ < jobs : nc++ < limit));
	}

	/* Pinned chats keep a fixed order (2026-11-18, task board: "pinned chat order should be fixed, and able to be reordered by
	   dragging"): meta `pinOrder`, smallest first. A chat pinned without one (just pinned from any path: the page, voice, the
	   concierge, buildctl; or every pin from before this change) goes at the bottom, newest message first; an unpinned chat drops its
	   number. Rows get `pinOrder` too. */
	pinOrderFix(rows) {
		const meta = (id) => this.store.session(id);
		const has = (r) => typeof meta(r.id)?.pinOrder === 'number';
		const pins = rows.filter((r) => r.pinned);
		const fresh = pins.filter((r) => !has(r)).sort((a, b) => b.last - a.last);
		if (fresh.length) {
			let max = Math.max(-1, ...pins.filter(has).map((r) => meta(r.id).pinOrder));
			for (const r of fresh) meta(r.id).pinOrder = ++max;
			this.store.saveSoon();
		}
		for (const r of rows) {
			if (r.pinned) r.pinOrder = meta(r.id).pinOrder;
			else if (meta(r.id) && 'pinOrder' in meta(r.id)) { delete meta(r.id).pinOrder; this.store.saveSoon(); }
		}
	}

	// The chat operations (stage 4, 2026-11-26): what PATCH /api/sessions/:id and the spoken commands used to each do themselves.
	// `x` is a view or the id of a loaded view; `by` says who asked ('page', 'voice', ...) and is only for callers that want to know.
	// Like the PATCH handler they leave the feed ping to the caller (one per request).
	viewOf(x) { const v = typeof x === 'string' ? this.views.get(x) : x; if (!v) throw Object.assign(new Error('no such conversation'), { status: 404 }); return v; }
	pin(x, on, { by } = {}) {
		const v = this.viewOf(x), was = Boolean(this.store.session(v.id)?.pinned);
		this.store.upsertSession(v.id, { pinned: on, origin: this.store.session(v.id)?.origin || 'adopted', cwd: v.cwd });
		if (was !== on) this.pinTop(v.id, on); // a fresh pin goes at the bottom of the pinned ones
	}
	// archiving puts a session to sleep, which would silently kill a running turn and its background work (a workflow known only from task events too, hence deep): refused (409) while busy
	async archive(x, on, { by } = {}) {
		const v = this.viewOf(x);
		if (on && busyWhy(v.live, { deep: true })) throw Object.assign(new Error('Claude is still busy in this session. Stop it first, then archive.'), { status: 409 });
		this.store.upsertSession(v.id, { archived: on, origin: this.store.session(v.id)?.origin || 'adopted', cwd: v.cwd });
		if (on) await v.live?.sleep('idle');
	}
	// POST /api/sessions/:id/sleep: put the process to sleep, but never under running work (deep: a workflow known only from task events too), 409
	restartClaude(x) { return restartChat(this, this.viewOf(x), { busy: busyWhy }); } restartRunning(match) { return restartAll(this, match, { busy: busyWhy }); } // lib/restart-chat.mjs
	async sleepIdle(x) { const v = this.viewOf(x);
		if (busyWhy(v.live, { deep: true })) throw Object.assign(new Error('Claude is still busy in this session. Stop it first.'), { status: 409 });
		await v.live?.sleep('idle');
	}
	// conversation mode, any chat, on or off. A process already running is told with its next message (convoBrief). No change when it is already so.
	setConvo(x, on, { by } = {}) {
		const v = this.viewOf(x);
		if (Boolean(this.store.session(v.id)?.convo) === on) return false;
		this.store.upsertSession(v.id, { convo: on, origin: this.store.session(v.id)?.origin || 'adopted', cwd: v.cwd });
		v.convoBrief = v.live ? (on ? 'on' : (v.convoBrief === 'on' ? null : 'off')) : null;
		v.pushStatus();
		return true;
	}
	// pinned now: below every other pinned chat (Ben, 2026-11-18: "new pinned chats should go at the bottom of the pinned list");
	// unpinned: no number. (The name is from when a fresh pin went on top.)
	pinTop(id, on) {
		const m = this.store.session(id); if (!m) return;
		if (!on) { delete m.pinOrder; return; }
		const nums = Object.values(this.store.data.sessions).filter((x) => x !== m && x.pinned && typeof x.pinOrder === 'number').map((x) => x.pinOrder);
		m.pinOrder = Math.max(-1, ...nums) + 1;
	}

	// PUT /api/pins {ids}: the pinned chats in the order he dragged them to. Pinned chats the page did not send (filtered out
	// by a chip there) follow, in their old order.
	setPinOrder(ids) {
		if (!Array.isArray(ids) || ids.length > 500 || !ids.every((id) => typeof id === 'string')) throw Object.assign(new Error('ids: a list of session ids'), { status: 400 });
		const all = Object.entries(this.store.data.sessions).filter(([, m]) => m.pinned);
		const given = ids.filter((id) => this.store.session(id)?.pinned);
		const set = new Set(given);
		const rest = all.filter(([id]) => !set.has(id)).sort(([, a], [, b]) => (a.pinOrder ?? -Infinity) - (b.pinOrder ?? -Infinity)).map(([id]) => id);
		[...given, ...rest].forEach((id, i) => { this.store.session(id).pinOrder = i; });
		this.store.saveSoon(); this.pingFeed();
		return { order: [...given, ...rest] };
	}

	/* ----- housekeeping ----- */
	pingFeed() { this.feed.ping(); }

	/* Progress bars (Ben, 2026-11-16: "progress bar hook for tool use similar to tqdm"). A command reports through the
	   `build-progress` tool (tools/build-progress, installed to ~/.local/bin by deploy.sh; tools/build_progress.py for Python),
	   which appends one JSON line per update to $BUILD_PROGRESS = DATA/progress/<session>.jsonl: { id, n, total | pct, label,
	   start, done, ok, t }. This reads what was appended twice a second for sessions that are awake and pushes the bars with the
	   status frame (straight to the open pages, not through pushStatus: no sidebar reload per tick). A finished bar stays 6 s;
	   one that has been silent for 30 min is dropped. */
	progressFile(id) { return path.join(this.dataDir, 'progress', `${id}.jsonl`); }
	pollProgress() {
		const now = Date.now();
		for (const v of this.views.values()) {
			if (!v.bars || (!v.live && !v.bars.size)) continue;
			if (isRemote(v.machine)) { try { pollRemote(this, v, now); } catch (e) { console.error('[progress]', v.id, e?.message); } continue; } // its file is on the machine (lib/remote-progress.mjs, issue #44); this runs on a timer: nothing may throw out of it
			let changed = false;
			try {
				const file = this.progressFile(v.id), size = statSync(file).size;
				if (size < (v.progOff || 0)) v.progOff = 0;
				if (size > (v.progOff || 0)) {
					const from = Math.max(v.progOff || 0, size - (256 << 10)), buf = Buffer.alloc(size - from), fd = openSync(file, 'r');
					try { readSync(fd, buf, 0, buf.length, from); } finally { closeSync(fd); }
					v.progOff = size; changed = applyProgress(v, buf.toString('utf8'), now);
					if (size > 1 << 20 && ![...v.bars.values()].some((b) => !b.done)) { writeFileSync(file, ''); v.progOff = 0; } // nothing running: start the file over
				}
			} catch {}
			if (expireBars(v, now) || changed) v.emit({ t: 'status', status: v.status() }, { store: false });
		}
	}

	// Per-agent detail of running workflows (lib/workflow-watch.mjs), only while a page is subscribed to that chat: read-only, async, every 3 s
	async pollWorkflows() {
		if (this.wfBusy) return; this.wfBusy = true;
		try {
			const keep = new Set(); for (const v of this.views.values()) for (const id of v.live?.tasks?.keys() || []) keep.add(id);
			this.wfWatch.prune(keep); // an ended workflow's state goes even when no page was open
			for (const v of this.views.values()) {
				const live = v.live; if (!live?.tasks || !v.subs?.size) continue;
				const wfs = [...live.tasks.values()].filter((t) => t.type === 'local_workflow');
				for (const id of [...live.wfDetail.keys()]) if (!live.tasks.has(id)) { live.wfDetail.delete(id); this.wfWatch.forget(id); }
				let changed = false;
				for (const t of wfs) {
					const file = this.pathMemo?.get(v.id); if (!file) continue; // the memo only: no sync directory scan on this timer
					let d = null; try { d = await this.wfWatch.detail({ key: t.id, folder: sessionFolder(file), launch: t.toolUseId ? live.wfLaunch.get(t.toolUseId) : null, since: t.since }); } catch (e) { console.error('workflow', v.id.slice(0, 8), e.message); }
					const was = live.wfDetail.get(t.id);
					if (JSON.stringify(d) !== JSON.stringify(was || null)) { if (d) live.wfDetail.set(t.id, d); else live.wfDetail.delete(t.id); changed = true; }
				}
				if (changed) live.pushStatusSoon();
			}
		} catch (e) { console.error('workflows', e.message); } finally { this.wfBusy = false; }
	}

	sweep() {
		const now = Date.now();
		for (const [id, v] of this.views) {
			try { // one chat's throw does not skip the others
				if (!v.moving && this.store.session(id)?.pendingMove) this.settleMove(v); // background work that held a planned move has ended
				if (v.live) idleCompact(this, v, now); if (v.live?.canSleep(now)) { console.log(`[sleep] ${id.slice(0, 8)} idle ${Math.round((now - v.live.lastActivity) / 60000)} min`); Promise.resolve(v.live.sleep('idle')).catch((e) => console.error('[sleep]', id.slice(0, 8), e?.message || e)); }
				if (evictable(v) && now - v.lastTouched > 10 * 60_000) this.views.delete(id);
			} catch (e) { console.error('[sweep]', id.slice(0, 8), e?.stack || e); }
		}
	}

	// Ask every claude to finish writing and exit, and wait for it (bounded), so a restart never
	// overlaps an old process with a new one on the same transcript.
	async shutdown() {
		this.stopping = true; // drain() (and so releaseSlots()) does nothing from here on
		const lives = [...this.views.values()].map((v) => v.live).filter(Boolean);
		for (const v of this.views.values()) { for (const res of v.subs) { try { res.end(); } catch {} } v.subs.clear(); } // nothing writes to an ended stream while the sessions sleep (architecture review, 2026-11-25)
		let cap; try { await Promise.race([Promise.all(lives.map((l) => l.sleep('idle'))), new Promise((r) => { cap = setTimeout(r, 6000); })]); } finally { clearTimeout(cap); } // the 6 s bound is dropped once the sessions are asleep
		for (const l of lives) { try { l.q.close(); } catch {} }
		this.store.flush();
	}
}

// a bar as the page gets it: fraction done, rate per second and seconds left when they can be worked out
function barOut(b) {
	const frac = b.total ? Math.max(0, Math.min(1, (b.n || 0) / b.total)) : b.pct != null ? b.pct / 100 : null;
	const secs = (b.at - b.t0) / 1000;
	let eta = null, rate = null;
	if (!b.done && secs >= 2) {
		if (b.total && b.n != null && b.n > b.n0) { rate = (b.n - b.n0) / secs; eta = (b.total - b.n) / rate; }
		else if (b.pct != null && b.p0 != null && b.pct > b.p0) eta = (100 - b.pct) / ((b.pct - b.p0) / secs);
	}
	return { id: b.id, label: b.label, n: b.n ?? null, total: b.total ?? null, frac: b.done && b.ok ? 1 : frac, rate, eta: eta != null && eta < 360000 ? Math.round(eta) : null, done: Boolean(b.done), ok: b.ok !== false, since: b.t0 };
}

// the first line of a reply, for a notification (lib/notify.mjs)
const firstLine = (s) => String(s || '').split('\n').map((l) => l.replace(/^[#>*\-\s]+/, '').trim()).find(Boolean) || '';
function replyHead(v) { // the opening line of the turn's last reply
	for (let i = v.events.length - 1; i >= 0 && i > v.events.length - 60; i--) {
		const e = v.events[i];
		if (e.t === 'assistant' && !e.parent) { const b = [...e.blocks].reverse().find((x) => x.type === 'text' && x.text?.trim()); if (b) return firstLine(b.text); }
		if (e.t === 'user') return '';
	}
	return '';
}
function lastText(v) {
	for (let i = v.events.length - 1; i >= 0 && i > v.events.length - 60; i--) {
		const e = v.events[i];
		if (e.t === 'assistant' && !e.parent) { const b = [...e.blocks].reverse().find((x) => x.type === 'text'); if (b) return tailText(b.text); }
		if (e.t === 'user') return userPreview(e); // build's own message is never "You"
	}
	return '';
}

export { projectName, setScratch, userTitle, transcriptPath, mirrorAgentName, lastMessageAt, tailText, tailPreview, moveSync, isAppSession }; // the readers live in transcripts.mjs
