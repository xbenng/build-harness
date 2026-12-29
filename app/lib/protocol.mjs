import { USER_NAME } from './site.mjs';
// The page protocol, written down (roadmap stage 6, 2026-11-26). Three contracts between the server and the page:
//   STATUS_KEYS  the object View.status() (lib/chat.mjs) sends, in `hello` on a chat's event stream and as {t:'status'}
//   EVENT_TYPES  what comes down a chat's stream, GET /api/sessions/<id>/events (SSE): the log (`stored`: kept in View.events with a
//                `seq`, replayed after a reconnect) and live-only events (`stored: false`: delta, progress, status...)
//   FEED_TYPES   what comes down the all-chats feed, GET /api/feed (SSE)
// Nothing at runtime imports this: test/protocol.test.mjs checks the lists against the code (a status() key, an emit({ t: '<x>' })
// or a feed/stream frame written anywhere in lib/, routes/ or server.mjs that is not listed here fails it; so does a type the page never handles, and the other way round).
// Add a type here in the same commit that adds it. Fields are the ones the page reads; an event may carry more (`at`, `seq`, `ts`).

// key -> { type, meaning }. Every key is present in every status().
export const STATUS_KEYS = {
	id: { type: 'string', meaning: 'session id' },
	cwd: { type: 'string', meaning: 'working folder' },
	account: { type: 'string', meaning: 'profile (Claude config dir) the chat runs under' },
	epoch: { type: 'string', meaning: 'changes whenever the log is rebuilt; a page with another epoch starts over' },
	awake: { type: 'boolean', meaning: 'a claude process is running for it' },
	convo: { type: 'boolean', meaning: 'conversation mode (voice bar) is on' },
	meeting: { type: 'boolean', meaning: 'meeting mode is on' },
	mark: { type: 'object|null', meaning: 'the chat mark (identicon seed/colour) from meta; auto: true = the hue given at creation (lib/marks.mjs)' },
	state: { type: "'asleep'|'idle'|'running'|'requires_action'|...", meaning: 'Live.state(), or asleep with no process' },
	bgTasks: { type: 'object[]', meaning: 'background tasks with hasOutput (the activity panel)' },
	tasks: { type: 'object[]', meaning: 'everything running under it: background commands/agents/monitors and foreground subagents' },
	progress: { type: 'object[]', meaning: 'build-progress bars (fraction, rate, seconds left)' },
	mics: { type: 'object[]', meaning: 'microphones feeding its conversation or meeting, on any device' },
	pending: { type: 'string[]', meaning: 'request ids of permission/plan/question cards the running claude waits on' },
	approvals: { type: '{id, kind, danger}[]', meaning: "of those, the approval ('permission') and plan ('plan') cards, oldest first (the page's asking-permission chip)" },
	asks: { type: 'number', meaning: 'count of open question cards plus open secret forms (that do not hold the chat)' },
	askIds: { type: 'string[]', meaning: 'the open question cards, by id' },
	asksHeld: { type: '{id, until}[]', meaning: 'question cards Claude is waiting on (wait_for_answer)' },
	archived: { type: 'boolean', meaning: 'the chat is archived (its settings sheet then offers Unarchive)' },
	notify: { type: "'all'|'asks'|'off'|null", meaning: "the chat's bell (lib/notify.mjs); null = App Settings' default level" },
	muteUntil: { type: 'number|null', meaning: 'notifications muted until then (only "needs you" comes through)' },
	board: { type: 'string|null', meaning: 'the board card this chat was dispatched for (its finish and questions push as the card)' },
	secrets: { type: 'number', meaning: 'count of open secret forms' },
	wakes: { type: '{id,label,due}[]', meaning: 'wake hooks waiting for this chat (lib/wakes.mjs forChat; the activity panel rows)' },
	wakeList: { type: '{id,label,kinds,at,deadline,next,created,by,message}[]', meaning: 'the same hooks with their trigger kinds, times and message, soonest first (lib/wakes.mjs brief; the header clock, js/wake-marks.js)' },
	desktops: { type: 'array', meaning: 'virtual desktops this chat owns (lib/desktop.mjs): { id, display, kind, label, by, width, height, viewers, agentAt, agentDid }' },
	follows: { type: 'object[]', meaning: 'work this chat follows or was offered to follow' },
	queued: { type: '{id,text,images,files,reason,now}[]', meaning: 'queued, parked and held messages not yet sent' },
	pendingMove: { type: '{project,cwd,account}|null', meaning: 'a move waiting for the chat to go idle (moveSoon); the sheet shows it with Cancel move' },
	model: { type: 'string|null', meaning: 'model in use (live, else chosen, else last ran)' },
	chosen: { type: 'string|null', meaning: 'model picked for this chat (null = default)' },
	effort: { type: 'string|null', meaning: 'reasoning effort picked (null = Default)' },
	ultracode: { type: 'boolean', meaning: 'ultracode mode on' },
	systemPrompt: { type: 'string', meaning: 'custom system prompt text' },
	promptKind: { type: 'string', meaning: 'selected prompt kind' },
	promptKinds: { type: 'string[]', meaning: 'prompt kinds applied' },
	mode: { type: 'string', meaning: 'permission mode (default bypassPermissions)' },
	context: { type: 'object|null', meaning: 'context usage numbers from meta' },
	compact: { type: 'object', meaning: 'where the chat auto-compacts: at (its own pick or null), value, source (chat | default), dflt (the default), running/pending, pausedUntil, floor, max, last (the last compaction) (lib/compaction.mjs compactStatus)' },
	title: { type: 'string|null', meaning: 'chat title' },
	pins: { type: 'object[]', meaning: 'files, links, pictures and messages pinned in this chat' },
	hides: { type: 'object[]', meaning: 'items hidden from the files pane' },
	since: { type: 'number|null', meaning: 'when the running turn began (ms)' },
	activity: { type: 'object|null', meaning: 'phase the CLI is in (requesting, compacting, retry, hook...)' },
	payer: { type: 'string|null', meaning: 'name of the spare login paying for the process' },
	payerKind: { type: "'oauth'|'api'|null", meaning: 'kind of that spare login' },
	apiSpent: { type: 'number|null', meaning: 'US$ this chat has cost on API keys, all told (js/apicost.js)' },
	stats: { type: '{turns,workMs,cost}|null', meaning: 'chat-level usage: finished turns and ms Claude worked since build began counting, plus the whole chat US$ at API prices (cost may be null); the sheet\'s Usage section' },
	payerWhy: { type: 'string|null', meaning: 'why the own login is not paying while a spare or API key does ("5-hour limit until …", "Fable weekly cap until …"; lib/spares.mjs reason())' },
};

// t -> { meaning, fields, stored, via }. `via`: 'log' = emitted by View.emit (`stored` says whether it is kept in the log and replayed);
// 'stream' = written by the events route itself.
export const EVENT_TYPES = {
	// the stream's own frames (server.mjs GET /api/sessions/<id>/events, lib/http.mjs)
	hello: { meaning: 'first frame of a connection: version, log epoch and whether the page must start over', fields: 'version epoch reset older status partial project models', stored: false, via: 'stream' },
	caughtup: { meaning: 'the replay is complete; live events follow', fields: '', stored: false, via: 'stream' },
	beat: { meaning: 'keep-alive every 15 s, carries the page version and the newest What\'s new entry worth a toast', fields: 'version notes', stored: false, via: 'stream' },
	status: { meaning: 'the whole View.status() object, after any change', fields: 'status', stored: false, via: 'log' },
	// the conversation
	user: { meaning: `a message ${USER_NAME} sent`, fields: 'uuid cid text images files midTurn command delivery', stored: true, via: 'log' },
	delivery: { meaning: 'what became of a message sent into a running turn (lib/msg-delivery.mjs): waiting, seen, next, dropped, lost', fields: 'uuid state', stored: true, via: 'log' },
	assistant: { meaning: 'a reply (text, thinking, tool_use blocks); parent = the Task tool_use it belongs to', fields: 'uuid mid parent blocks needsLogin synthetic', stored: true, via: 'log' },
	tool_result: { meaning: 'result of a tool_use', fields: 'uuid id parent isError text images', stored: true, via: 'log' },
	echo: { meaning: 'conversation mode heard Claude\'s own voice from the speaker and dropped it before it reached Claude (lib/voice.mjs echoDropped)', fields: 'text why matched score', stored: true, via: 'log' },
	delta: { meaning: 'streamed text or thinking piece of the reply in flight', fields: 'kind text parent', stored: false, via: 'log' },
	thinking_tokens: { meaning: 'token estimate behind the thinking step', fields: 'tokens', stored: false, via: 'log' },
	sub_think: { meaning: 'a subagent is thinking: characters of its thinking gathered per 150 ms (no text), for the activity sounds', fields: 'chars parent', stored: false, via: 'log' },
	progress: { meaning: 'seconds a running tool has taken', fields: 'toolUseId tool seconds parent', stored: false, via: 'log' },
	activity: { meaning: 'the CLI phase (kind null = none)', fields: 'kind since attempt max delayMs status error name event', stored: false, via: 'log' },
	result: { meaning: 'a turn finished', fields: 'subtype isError durationMs turns cost errors text preempted', stored: true, via: 'log' },
	init: { meaning: 'the process started: model, mode, slash commands', fields: 'model mode cwd commands version', stored: true, via: 'log' },
	models: { meaning: 'the list of models the process supports', fields: 'models', stored: false, via: 'log' },
	memory: { meaning: 'memories recalled into the turn', fields: 'mode memories', stored: true, via: 'log' },
	compact: { meaning: 'the conversation was compacted (or a compact summary replayed)', fields: 'trigger preTokens postTokens point text', stored: true, via: 'log' },
	// cards that wait for Ben
	permission: { meaning: 'a tool needs approval', fields: 'reqId tool input toolUseId danger canAlways analysis', stored: true, via: 'log' },
	permission_analysis: { meaning: 'the safety check of a permission card finished', fields: 'reqId analysis error', stored: true, via: 'log' },
	question: { meaning: 'a question card (AskUserQuestion)', fields: 'reqId questions async', stored: true, via: 'log' },
	secret: { meaning: 'a secret form (request_secret); never carries the value', fields: 'reqId label note path multiline replace passwords site fields state replaced reason by', stored: true, via: 'log' },
	plan: { meaning: 'a plan awaiting approval (ExitPlanMode)', fields: 'reqId plan keys', stored: true, via: 'log' },
	resolved: { meaning: 'a card was answered, decided, cancelled or went stale', fields: 'reqId answers notes note decision cancelled declined withdrawn reason by secret path replaced fields', stored: true, via: 'log' },
	// other news in the log
	task: { meaning: 'a background task or subagent started, changed or ended (task_progress is live only)', fields: 'kind taskId toolUseId description taskType status summary background lastTool', stored: 'mixed', via: 'log' },
	taskdone: { meaning: 'a background task reported back (its task-notification)', fields: 'from the notification', stored: true, via: 'log' },
	follow: { meaning: 'updates on work this chat follows', fields: 'items', stored: true, via: 'log' },
	peer: { meaning: 'a message from another Claude session', fields: 'from text', stored: true, via: 'log' },
	suggest: { meaning: 'suggestions waiting from a public link', fields: 'items', stored: false, via: 'log' },
	note: { meaning: 'a one-line notice in the chat (a few are live only); times: the reset times in text, for the page to write in its own zone (lib/local-times.mjs)', fields: 'text bad pre times', stored: 'mixed', via: 'log' },
	error: { meaning: 'something went wrong', fields: 'text', stored: true, via: 'log' },
	show: { meaning: 'a chat asked to move the screen to another chat (show_chat, lib/voice.mjs): a page on this chat opens it', fields: 'id title', stored: false, via: 'log' },
	takeover: { meaning: 'the session is owned by a Claude Code background session; offers to stop it', fields: 'short text', stored: true, via: 'log' },
};

// t -> { meaning, fields }. GET /api/feed: every open page, about all chats.
export const FEED_TYPES = {
	version: { meaning: 'first frame: the page version (a page on another hash reloads)', fields: 'version' },
	beat: { meaning: 'keep-alive every 15 s; a feed silent for 40 s is reopened; notes = the newest What\'s new entry worth a toast', fields: 'version notes' },
	notes: { meaning: 'What\'s new (lib/release-notes.mjs): an entry worth a toast arrived, or entries were marked seen', fields: 'id seen version' },
	changed: { meaning: 'the chat list or a chat changed (debounced 150 ms): reload the list', fields: '' },
	restart: { meaning: 'build is restarting or restart state changed', fields: '' },
	tools: { meaning: 'the tools and connectors list of an account changed', fields: 'account' },
	usage: { meaning: "a profile's plan usage moved: a chat's rate_limit_event, a limit hit or cleared (lib/usage-live.mjs); the sidebar bar redraws from rows", fields: 'account rows' },
	board: { meaning: 'the task board changed', fields: '' },
	notice: { meaning: 'in-app toasts from the notification router (lib/notify.mjs): a page in use shows them instead of a push', fields: 'items[{sid,kind,title,body,url}]' },
	'notice-gone': { meaning: "a chat's notification was dismissed somewhere (lib/notify.mjs dismiss): every page drops its toast and this device's system notifications for it", fields: 'sid' },
	jobs: { meaning: 'a scheduled job started or ended', fields: '' },
	prefs: { meaning: 'a shared preference was saved (the sender ignores its own, matched by tab)', fields: 'tab accent draft working newModel newModels acctColors restartHold hideScratch showJobs showTunnel pinnedProjects followDefault minutesModel keepAudio keepVoiceAudio meetingInsights powerRate' },
};

// The other streams with a "t", for completeness (their pages are not part of the chat page's renderer).
export const OTHER_STREAM_TYPES = {
	meeting: { beat: 'keep-alive', backlog: 'lines so far, speakers, cards, headcount', line: 'a transcript line', snap: 'ask the page for a screen shot', reword: 'lines got new words (re-transcribed from kept audio)', audio: 'is audio kept for this meeting (available, keep, own)', relabel: 'speaker labels changed (a change with unsure: true shows as Unclear, guess = best-guess speaker)', speakers: 'speaker list changed', headcount: 'how many people he said are in the meeting (n, 0 = let the voices decide)', mics: 'microphones on now', meeting: 'which meeting record this stream is in (mid, title, project, paths); sent on open and when it starts or is renamed/moved', minutes: 'the meeting\'s minutes: {mid, md (names filled in, \'\' = none yet), v (counts changes in a server run), at (ms of the last change), busy (a pass is running)}; on open, after each update and when a pass starts or ends', card: 'a meeting watch card', 'card-held': 'cards held back', 'card-state': 'a card changed state' },
	voice: { beat: 'keep-alive', hello: 'stream open (epoch)', delta: 'words', audio: 'mp3 of a sentence', status: 'working / waiting / bg / mics', break: 'paragraph break', tool: 'a tool started', think: 'the thinking stream (activity sounds): {tokens} running estimate, {text} a chunk of thinking text (~120 ms), and for subagents {sub:1, chars} the pace only', toolend: 'a tool ended', user: `what ${USER_NAME} said`, turnend: 'turn finished', spoken: 'last sentence played', note: 'a spoken or shown notice', command: 'a spoken command acted' },
	term: { hello: 'terminal id', o: 'output', exit: 'process ended' },
};
