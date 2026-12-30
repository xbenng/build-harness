// One answer to "is this the live service?" (architecture review 2026-11-25, stage 1). Before, each place decided for itself from
// RESTRICT_CWD, SHARED_PROMPT_LINK, BUILD_TEST_INSTANCE or NODE_TEST_CONTEXT, and the default was "act for real".
//
//   LIVE  the real service: the unit sets BUILD_LIVE=1. Never true inside `node --test` or in a marked test instance, whatever else the env says.
//   TEST  a throwaway instance (test/instance.sh sets BUILD_TEST_INSTANCE; RESTRICT_CWD also marks one).
//   Pushes to the user's devices go through lib/notify.mjs (Web Push, APNs, UnifiedPush, toasts); there is no other channel (ntfy removed 2026-12-15).
//
// baseEnv() (lib/bootenv.mjs) strips BUILD_LIVE, so chats and their children never inherit it; only the server the unit starts is live.
// Anything that reaches outside the box (a push) must go through here, so a test or a throwaway instance can never do it by default.
// RESTRICT_CWD (which folders a chat may run in) and SHARED_PROMPT_LINK (which DATA_DIR may link profiles) stay their own settings.
import { isIP } from 'node:net';
import path from 'node:path';
import { hostname, homedir } from 'node:os';
import { makeGate, emailList } from './gate.mjs';

export const isTest = (env = process.env) => Boolean(env.BUILD_TEST_INSTANCE || env.RESTRICT_CWD);
// a shell inside a live chat inherits the unit's BUILD_LIVE=1: a marked test instance started from it is still not live
export const isLive = (env = process.env) => env.BUILD_LIVE === '1' && !env.NODE_TEST_CONTEXT && !isTest(env);
export const LIVE = isLive();
export const TEST = isTest();

// The memory explorer (lib/memory.mjs): memory-dream's folder (its per-folder run logs: runs/ for the first profile, runs-<name>/ for
// the others; default <PROJECTS_DIR>/memory-dream), and how many days a note deleted from the page can be brought back.
export const memoryDreamDir = (projectsDir, env = process.env) => env.MEMORY_DREAM_DIR || path.join(projectsDir, 'memory-dream');
// meaning search for ⌃G (lib/semantic.mjs, Ben 2026-12-03): a small local model; SEMANTIC=0 turns it off. Off in tests and throwaway
// instances unless SEMANTIC=1 (loading the model costs a few seconds of CPU and ~430 MB; it is unloaded after 25 idle minutes). SEMANTIC_THREADS: CPU threads for the model.
export const semanticConfig = (env = process.env) => ({ warm: env.SEARCH_WARM !== '0', on: env.SEMANTIC ? env.SEMANTIC !== '0' : !isTest(env) && !env.NODE_TEST_CONTEXT, threads: Math.max(1, Math.min(8, Number(env.SEMANTIC_THREADS) || 2)), model: env.SEMANTIC_MODEL || 'Xenova/bge-base-en-v1.5', idleMs: Math.max(10_000, Number(env.SEMANTIC_IDLE_MS) || 25 * 60_000) }); // longer than the 10-minute file sweep, so a sweep alone does not reload it each time
// the AI summary of a background command in the activity panel's output sheet (lib/task-summary.mjs, Ben 2026-12-16): a small model call.
// TASK_SUMMARY=0 turns it off; off on a test instance unless TASK_SUMMARY=1. TASK_SUMMARY_MODEL picks the model (default haiku).
export const taskSummaryConfig = (env = process.env) => ({ on: env.TASK_SUMMARY ? env.TASK_SUMMARY !== '0' : !isTest(env), model: env.TASK_SUMMARY_MODEL || 'haiku' });
// how long the sidebar list stays cached (ChatManager.sessions); test/perf/run.mjs sets it short so a run need not wait out 4 s each time
export const LIST_CACHE_MS = Math.max(50, Number(process.env.LIST_CACHE_MS) || 4000);
// one automatic retitle of a chat Ben has not named, after its first turn (lib/shorttitle.mjs, Ben 2026-12-04): a small model call. AUTO_RETITLE=0 turns it off;
// off in tests and throwaway instances unless AUTO_RETITLE=1 (no model calls from a test)
export const autoRetitle = (env = process.env) => (env.AUTO_RETITLE ? env.AUTO_RETITLE !== '0' : !isTest(env) && !env.NODE_TEST_CONTEXT);
// build's own idle compaction (lib/idle-compact.mjs, issue #159): on unless IDLE_COMPACT=0; after this many idle minutes (Claude Code's own: about 54, inside the 1 h cache), for a chat at or over this many tokens
export const idleCompactConfig = (env = process.env) => { const t = Number(env.IDLE_COMPACT_MIN_TOKENS); return { on: env.IDLE_COMPACT !== '0', minMs: Math.max(1, Number(env.IDLE_COMPACT_MIN) || 54) * 60_000, minTokens: env.IDLE_COMPACT_MIN_TOKENS && t >= 0 ? t : 200_000 }; };
export const memoryTrashDays = (env = process.env) => Math.max(1, Number(env.MEMORY_TRASH_DAYS) || 30);

// Meeting records (lib/meeting-records.mjs): a chat's transcript is cut into meetings. A new line this long after the meeting's last
// one starts a new meeting (default 2 h); a live meeting's transcript.md/minutes.md are regenerated at most this often (default 60 s);
// after a speaker rename/merge/regroup, this soon (default 1.5 s; one regroup relabels in bursts).
export const outboxHoldMs = (env = process.env) => Math.max(200, Number(env.OUTBOX_HOLD_MS) || 5000); // a message sent to a chat from the Quick thought search waits this long, with Undo (lib/outbox.mjs)
// What's new (lib/release-notes.mjs): the push's hold and gap, the inbox poll, and the Haiku fallback (off in tests)
export const releaseNotesConfig = (env = process.env) => ({
	holdMs: Math.max(0, Number(env.RELEASE_NOTES_HOLD_MS ?? 10 * 60_000)),
	gapMs: Math.max(0, Number(env.RELEASE_NOTES_GAP_MS ?? 3 * 3600_000)),
	pollMs: Math.max(1000, Number(env.RELEASE_NOTES_POLL_MS) || 60_000),
	generate: env.RELEASE_NOTES_GENERATE ? env.RELEASE_NOTES_GENERATE !== '0' : !env.NODE_TEST_CONTEXT && !env.RESTRICT_CWD && !env.BUILD_TEST_INSTANCE,
	retryMs: Math.max(1000, Number(env.RELEASE_NOTES_RETRY_MS) || 10 * 60_000),
});
export const meetingGapMs = (env = process.env) => Math.max(1000, Number(env.MEETING_GAP_MS) || 2 * 3600_000);
export const meetingRenderMs = (env = process.env) => Math.max(10, Number(env.MEETING_RENDER_MS) || 60_000);
export const meetingRelabelMs = (env = process.env) => Math.max(10, Number(env.MEETING_RELABEL_MS) || 1500);
// Minutes keeper (lib/meeting-minutes.mjs, Ben 2026-11-30): a small model keeps a meeting's minutes up to date. It runs after `minLines` new speech
// lines or `everyMs` after anything new arrived (whichever is first), never closer than `minGapMs`; MEETING_MINUTES=0 turns it off. `model` is for
// those passes (default Sonnet since 2026-12-01; the App Settings pick `minutesModel` in prefs.json wins over it, see minutesModels() in
// lib/meeting-minutes.mjs), `finalModel` for the one pass at End & summarize and "Write minutes" (default Sonnet; Opus when the pick is Opus).
// A local model server (llama.cpp's llama-server, which speaks the Anthropic Messages API) offered as extra rows in the model
// picker (Ben, 2026-12-05: "can we have the local model be used through build harness?", then "Picker entry only"). Empty
// LOCAL_LLM_URL = off. LOCAL_LLM_MODELS: "id=Name,…" (the server's model ids, as in its models.ini); LOCAL_LLM_KEY_FILE: a file
// holding its API key; LOCAL_LLM_CONTEXT: the context window each model was loaded with (Claude Code assumes 1M for an unknown
// model and would never compact before the server refuses). LOCAL_SEARCH_URL: a SearXNG instance whose JSON API backs the
// web_search tool local chats get instead of Claude's WebSearch (lib/searchtool.mjs). lib/local-llm.mjs turns this into rows and a chat's env.
export const localLlm = (env = process.env) => {
	const url = String(env.LOCAL_LLM_URL || '').trim().replace(/\/+$/, '');
	const models = String(env.LOCAL_LLM_MODELS || '').split(',').map((x) => x.trim()).filter(Boolean)
		.map((x) => { const i = x.indexOf('='); const id = (i < 0 ? x : x.slice(0, i)).trim(); return { id, name: (i < 0 ? '' : x.slice(i + 1).trim()) || id }; })
		.filter((m) => m.id && !/^claude-|^(default|opus|sonnet|haiku|fable)$/i.test(m.id));
	return { on: Boolean(url && models.length), url, models, searchUrl: String(env.LOCAL_SEARCH_URL || '').trim().replace(/\/+$/, ''), defaultModel: String(env.DEFAULT_MODEL || '').trim() || null, keyFile: String(env.LOCAL_LLM_KEY_FILE || '').trim(), context: Math.max(8192, Number(env.LOCAL_LLM_CONTEXT) || 131072) };
};
// Shared Claude Code history with a WINDOWS host (lib/host-history.mjs, compose.history-windows.yaml): HOST_PATH_MAP = one or more
// "<Windows folder>=<container folder>" pairs, comma- or semicolon-separated (e.g. C:\Users\you\code=/workspace; / or \ both work);
// HOST_CLAUDE_PROJECTS_MOUNT = where the host's %USERPROFILE%\.claude\projects is mounted inside (e.g. /host-claude/projects).
// Both empty = off. HOST_HISTORY_SCAN_MS: how often the mounted folder is looked at for new Windows project folders.
export const hostHistoryConfig = (env = process.env) => ({
	map: String(env.HOST_PATH_MAP || '').trim(),
	mount: String(env.HOST_CLAUDE_PROJECTS_MOUNT || '').trim().replace(/\/+$/, ''),
	scanMs: Math.max(1000, Number(env.HOST_HISTORY_SCAN_MS) || 60_000),
});
export const MINUTES_MODELS = { haiku: 'claude-haiku-5-5', sonnet: 'claude-sonnet-5-6', opus: 'claude-opus-5-6' };
export const meetingMinutes = (env = process.env) => ({
	off: env.MEETING_MINUTES === '0',
	model: env.MEETING_MINUTES_MODEL || MINUTES_MODELS.sonnet,
	finalModel: env.MEETING_MINUTES_FINAL_MODEL || MINUTES_MODELS.sonnet,
	minLines: Math.max(1, Number(env.MEETING_MINUTES_LINES) || 25),
	everyMs: Math.max(10, Number(env.MEETING_MINUTES_EVERY_MS) || 180_000),
	minGapMs: Math.max(0, env.MEETING_MINUTES_GAP_MS === undefined || env.MEETING_MINUTES_GAP_MS === '' ? 60_000 : Number(env.MEETING_MINUTES_GAP_MS) || 0),
});

// Spelling glossary (lib/meeting-glossary.mjs, Ben 2026-12-01): per-project word lists for meetings. `auto` = a Haiku call reads the project's notes for
// proper nouns (off with MEETING_GLOSSARY_AUTO=0 or MEETING_MINUTES=0; a test instance never spends a call it was not given a client for).
export const meetingGlossary = (env = process.env) => ({
	auto: env.MEETING_GLOSSARY_AUTO !== '0' && env.MEETING_MINUTES !== '0',
	model: env.MEETING_GLOSSARY_MODEL || MINUTES_MODELS.haiku,
	refreshMs: Math.max(1000, Number(env.MEETING_GLOSSARY_REFRESH_MS) || 3600_000), // the notes are looked at (stat only unless they changed) once an hour per project
	warmMs: Math.max(0, env.MEETING_GLOSSARY_WARM_MS === undefined || env.MEETING_GLOSSARY_WARM_MS === '' ? 30_000 : Number(env.MEETING_GLOSSARY_WARM_MS) || 0), // glossary.md is re-checked at most this often
	ioMs: Math.max(50, Number(env.MEETING_GLOSSARY_IO_MS) || 8000), // a NAS read that takes longer is given up on (what is cached is used)
});

// Meeting insights (lib/meeting-insights.mjs, Ben 2026-12-02: "pull helpful insights in proactively"): the watcher's lookups are researched by a
// read-only helper. MEETING_INSIGHTS=0 turns it off (the App Settings switch, prefs.json meetingInsights, is read live as well); a test instance
// has it off unless MEETING_INSIGHTS=1 (so no test spends model calls). gapMs: least time between two lookups of a meeting; max: lookups
// per meeting-hour; timeoutMs: the hard limit of one lookup; briefTtlMs: how long a context brief is kept before a background refresh.
export const meetingInsights = (env = process.env) => ({
	off: env.MEETING_INSIGHTS === '0' || (isTest(env) && env.MEETING_INSIGHTS !== '1'),
	model: env.MEETING_INSIGHT_MODEL || 'claude-sonnet-5-6',
	gapMs: Math.max(0, env.MEETING_INSIGHT_GAP_MS === undefined || env.MEETING_INSIGHT_GAP_MS === '' ? 90_000 : Number(env.MEETING_INSIGHT_GAP_MS) || 0),
	max: Math.max(1, Number(env.MEETING_INSIGHT_MAX) || 15),
	timeoutMs: Math.max(1000, Number(env.MEETING_INSIGHT_TIMEOUT_MS) || 75_000),
	briefTtlMs: Math.max(1000, Number(env.MEETING_BRIEF_TTL_MS) || 30 * 60_000),
	briefModel: env.MEETING_BRIEF_MODEL || 'claude-haiku-5-5',
});

// Build's own virtual desktops (lib/desktop.mjs; Ben, 2026-12-07: "raise the concurrent virtual desktop cap from 3 to 16", measured first:
// 16 bare desktops cost ~0.3 GB together, a browser on one ~0.8 GB). DESKTOP_MAX is the one setting for how many run at once (1-64,
// default 16): desktop_start, the Desktop view's Start and remote_connect all go through Desktops.start(), which refuses past it.
// DESKTOP_IDLE_MIN: an unwatched desktop with nothing happening stops after this many minutes (default 120).
// Memory guard (Ben's pick on the question card, 2026-12-07: "Total cap + free-RAM check"): DESKTOP_MIN_FREE_MB = a start is refused when
// the box has less than this much RAM available (default 1536; 0 = no check); DESKTOP_SLICE_HIGH / DESKTOP_SLICE_MAX = MemoryHigh / MemoryMax
// the live service puts on the whole build-desktop.slice at boot (default 6G / 8G; "" or "infinity" = none). Per-desktop units keep their own.
export const DESKTOP_MAX_DEFAULT = 16;
export const desktopConfig = (env = process.env) => {
	const n = Math.round(Number(env.DESKTOP_MAX)), free = env.DESKTOP_MIN_FREE_MB;
	const size = (v, d) => { const x = String(v ?? d).trim(); return /^(infinity|\d+[KMGT]?)$/i.test(x) ? x : d; };
	// DESKTOP_SYSTEMD: 1 / 0 force the systemd start path (transient user services in build-desktop.slice) or plain detached processes; unset = 'auto'
	// (lib/desktop.mjs init(): a reachable systemd user manager means systemd, as on the maintainer's server; none, as in the Docker image, means processes).
	// DESKTOP_FIREFOX = the command desktop_start tells Claude to start Firefox with (the image sets firefox-esr); DESKTOP_APP_ENV = extra
	// KEY=VALUE words (space separated) added to the environment handed out for programs on a desktop (e.g. MOZ_DISABLE_CONTENT_SANDBOX=1).
	const appEnv = Object.fromEntries(String(env.DESKTOP_APP_ENV || '').split(/\s+/).map((w) => /^([A-Z_][A-Z0-9_]{0,40})=([\w.:/+-]{0,200})$/.exec(w)).filter(Boolean).map((m) => [m[1], m[2]]));
	return { systemd: env.DESKTOP_SYSTEMD === '0' ? false : env.DESKTOP_SYSTEMD === '1' ? true : 'auto', firefox: String(env.DESKTOP_FIREFOX || '~/.local/opt/firefox/firefox').replace(/[^\w ~./+-]/g, ''), appEnv,
		max: Number.isFinite(n) && n >= 1 ? Math.min(64, n) : DESKTOP_MAX_DEFAULT, maxSet: Number.isFinite(n) && n >= 1, idleMs: (Number(env.DESKTOP_IDLE_MIN) || 120) * 60_000,
		minFreeMb: free === undefined || free === '' || !Number.isFinite(Number(free)) ? 1536 : Math.max(0, Number(free)),
		sliceHigh: env.DESKTOP_SLICE_HIGH === '' ? 'infinity' : size(env.DESKTOP_SLICE_HIGH, '6G'), sliceMax: env.DESKTOP_SLICE_MAX === '' ? 'infinity' : size(env.DESKTOP_SLICE_MAX, '8G') };
};
// Tunnel machines in the Desktop view (lib/tunnel-desk.mjs; Ben, 2026-11-30 / 12-01): Ben's own `tunnel` CLI, logged in as a client
// (~/.config/tunnel/client.json). TUNNEL_BIN picks the binary (default ~/.local/bin/tunnel), TUNNEL_RELAY the relay (default the local
// one, so nothing loops out through the Pi), TUNNEL_DESKTOPS=0 turns the feature off. A test instance has it off unless TUNNEL_BIN is
// given (a fake CLI in the e2e test), so a throwaway instance never polls or opens the real machines.
export const tunnelConfig = (env = process.env, home = env.HOME || '') => ({
	off: env.TUNNEL_DESKTOPS === '0' || (isTest(env) && !env.TUNNEL_BIN),
	bin: env.TUNNEL_BIN || path.join(home, '.local/bin/tunnel'),
	creds: env.TUNNEL_CREDS || path.join(home, '.config/tunnel/client.json'),
	relay: env.TUNNEL_RELAY ?? 'http://127.0.0.1:8101/tunnel',
	syncMs: Math.max(1000, Number(env.TUNNEL_SYNC_MS) || 15_000),
	publicUrl: (env.TUNNEL_PUBLIC_URL || '').replace(/\/+$/, ''), // the relay's public install page (Add a machine shows its one-liners); empty = none
});
// Remote machines (lib/machines.mjs, docs/dev/remote-machines.md): chats whose claude runs on other computers through build-agent.
// MESH_RELAY = the build-relay this server meets its machines through (https://relay.example.com); empty = the feature is off and
// hidden. MESH_DIR = where this server's identity key and machine list live (default DATA_DIR/machines; the key is mode 600).
// a pull request linked to a chat (lib/pr-watch.mjs): GITHUB_TOKEN_FILE = a file holding a GitHub token, for private repositories (read at use)
export const prWatchConfig = (env = process.env) => ({ tokenFile: (env.GITHUB_TOKEN_FILE || '').trim() });
export const machinesConfig = (env = process.env, dataDir = env.DATA_DIR || '') => ({
	relay: (env.MESH_RELAY || '').trim().replace(/\/+$/, ''),
	dir: env.MESH_DIR || path.join(dataDir || '.', 'machines'),
	autoUpdate: env.MESH_AGENT_UPDATE !== '0', // keep paired agents on this server's agent code (lib/agent-update.mjs)
});
// RDP/VNC sessions on build's desktops (lib/remoteconnect.mjs; Ben, 2026-12-02). REMOTE_HOSTS = the saved hosts file (no secrets),
// REMOTE_CRED_DIR = where new login files go (<dir>/rdp|vnc/<name>.cred), FREERDP_BIN / VNCVIEWER_BIN the clients, REMOTE_CONNECT=0 off.
// FREERDP_OPENSSL_CONF = an OpenSSL config given to FreeRDP only (as its OPENSSL_CONF): the image sets one that turns on OpenSSL 3's legacy
// provider, so NTLM's MD4 and RC4 work for a domain sign-in (David, 2026-12-16); build's own Node OpenSSL never sees it. Empty = none.
// A test instance keeps both in its DATA_DIR unless given, so it never reads or writes the real hosts or logins.
export const remoteConfig = (env = process.env, home = env.HOME || '', dataDir = env.DATA_DIR || '') => ({
	off: env.REMOTE_CONNECT === '0',
	file: env.REMOTE_HOSTS || (isTest(env) ? path.join(dataDir, 'remote-hosts.json') : path.join(home, '.config/build/remote-hosts.json')),
	credDir: env.REMOTE_CRED_DIR || (isTest(env) ? path.join(path.dirname(path.resolve(dataDir || '.')), 'remote-logins') : path.join(home, '.config')), // beside DATA_DIR: a secret may not go inside it
	freerdp: env.FREERDP_BIN || 'xfreerdp3',
	vncviewer: env.VNCVIEWER_BIN || 'vncviewer',
	opensslConf: env.FREERDP_OPENSSL_CONF || '',
	// where new remote logins go (private issue #41): the vault (lib/remote-vault.mjs) while it runs, else a file; `file` keeps them files.
	// Test instances keep files unless asked (REMOTE_LOGINS=vault): VAULT_SOCKET there would be this machine's real vault
	logins: env.REMOTE_LOGINS === 'file' || env.REMOTE_LOGINS === 'vault' ? env.REMOTE_LOGINS : isTest(env) ? 'file' : 'vault',
});
// Wall power beside the CPU/GPU meters (lib/wallpower.mjs; Ben, 2026-12-10): a Home Assistant power sensor read with GET /api/states/<entity>.
// WALL_POWER_URL = HA's base URL, WALL_POWER_ENTITY = the sensor (W or kW), WALL_POWER_TOKEN_FILE = a file holding a long-lived HA token
// (mode 600; never sent to the page). Any of the three empty = off, and the meter stays hidden. WALL_POWER_POLL_S between reads (default 15),
// WALL_POWER_STALE_S = a reading older than this shows as stale (default 300: a cloud plug reports about once a minute).
export const wallPowerConfig = (env = process.env) => ({
	url: (env.WALL_POWER_URL || '').replace(/\/+$/, ''),
	entity: /^sensor\.[a-z0-9_]+$/.test(env.WALL_POWER_ENTITY || '') ? env.WALL_POWER_ENTITY : '',
	tokenFile: env.WALL_POWER_TOKEN_FILE || '',
	pollMs: Math.max(2, Number(env.WALL_POWER_POLL_S) || 15) * 1000,
	staleMs: Math.max(30, Number(env.WALL_POWER_STALE_S) || 300) * 1000,
	// optional: WALL_POWER_COVERS = what the main sensor powers, in a few words ("rack and network"), shown in the panel; WALL_POWER_HOST_ENTITY =
	// a second sensor INSIDE the main one that meters this host alone (a plug between the UPS and the host): the panel then splits the
	// main reading into host (CPU, GPU, the rest of the host) and everything else on the main sensor. Never added to the main reading.
	covers: String(env.WALL_POWER_COVERS || '').slice(0, 40),
	hostEntity: /^sensor\.[a-z0-9_]+$/.test(env.WALL_POWER_HOST_ENTITY || '') && env.WALL_POWER_HOST_ENTITY !== env.WALL_POWER_ENTITY ? env.WALL_POWER_HOST_ENTITY : '',
});
// Desktop screenshots kept for Ben (lib/desk-shots.mjs; Ben, 2026-12-05): each picture a desktop tool takes is saved as
// <dir>/<desktop id>/<desktop id>-<local time>.jpg so the transcript can show and link it. DESK_SHOTS=0 off; DESK_SHOT_KEEP pictures per desktop.
// A test instance or unit test writes to its own folder, never the live one.
export const deskShotConfig = (env = process.env) => ({
	dir: env.DESK_SHOTS === '0' ? '' : env.DESK_SHOT_DIR || (isTest(env) || env.NODE_TEST_CONTEXT ? '/tmp/build-desktop-shots-test' : '/tmp/build-desktop-shots'),
	keep: Math.max(1, Number(env.DESK_SHOT_KEEP) || 40),
});
// Office previews (lib/office.mjs): LibreOffice converts Word/PowerPoint to PDF and spreadsheets to HTML, inside bwrap, in its own scope.
// OFFICE_PREVIEW=0 turns it off; OFFICE_SANDBOX=0 runs soffice without bwrap (a box that has no bwrap; it still gets the timeout and caps).
export const officeConfig = (env = process.env) => ({
	off: env.OFFICE_PREVIEW === '0',
	sandbox: env.OFFICE_SANDBOX !== '0',
	soffice: env.SOFFICE_BIN || 'soffice',
	bwrap: env.BWRAP_BIN || 'bwrap',
	path: env.PATH || '/usr/bin:/bin', // where soffice and bwrap are looked for, and the converter's PATH outside the sandbox
	maxBytes: Math.max(1, Number(env.OFFICE_MAX_MB) || 40) * 1048576, // a bigger file is not converted
	timeoutMs: Math.max(1000, Number(env.OFFICE_TIMEOUT_MS) || 60_000), // a conversion still running then is killed
	memoryMax: env.OFFICE_MEMORY_MAX || '1536M', // systemd MemoryMax of the converter's scope
});
/* ----- site settings (packaging, docs/PACKAGING-PLAN.md "Settings contract"): what differs between one person's build and
   another's, with generic defaults. lib/site.mjs re-exports them with the helpers built on them; nothing personal is hard-coded. ----- */
const envOr = (k, d = '') => { const v = process.env[k]; return v === undefined || v === '' ? d : v; };
// the URL people open (no trailing slash); origins, push subject, share and chat links default to it
export const PUBLIC_ORIGIN = envOr('PUBLIC_ORIGIN', `http://localhost:${Number(process.env.PORT || 3009)}`).replace(/\/+$/, '');
// the site's own domain (build.example.com -> example.com; a two-label host stays itself; localhost or an IP -> ''): hosts under it count as private (meeting-insights webGuard)
// The VAPID subject Web Push is signed with (web-push throws unless it is an https: or mailto: URL, and Apple checks it): PUSH_SUBJECT as set,
// else PUBLIC_ORIGIN when that is https and not localhost, else a generic mailto: contact (a default Docker install is http://localhost:3009).
export const pushSubject = (env = process.env, origin = PUBLIC_ORIGIN) => { const set = (env.PUSH_SUBJECT || '').trim(); if (set) return set; try { const u = new URL(origin); if (u.protocol === 'https:' && u.hostname !== 'localhost') return u.origin; } catch {} return 'mailto:admin@example.com'; };
export const PUSH_SUBJECT = pushSubject();
export const SITE_DOMAIN = ((h) => { if (!h || isIP(h) || !h.includes('.')) return ''; const parent = h.split('.').slice(1).join('.'); return h.split('.').length > 2 && !/^(co|com|org|net|ac|gov|edu)\.[a-z]{2}$/.test(parent) ? parent : h; })((() => { try { return new URL(PUBLIC_ORIGIN).hostname.replace(/^\[|\]$/g, '').toLowerCase(); } catch { return ''; } })());
export const USER_NAME = envOr('USER_NAME', 'the user'); // how prompts name the person ("From Ben's task board"); they/them for any name
export const HOST_LABEL = envOr('HOST_LABEL', hostname()); // the machine's name in the page (meters, terminal, voice)
export const HOSTMON_URL = envOr('HOSTMON_URL'); // a host-monitor page the meters link to; empty = no link
export const HOSTMON_API = envOr('HOSTMON_API'); // its feed (host CPU share, GPU); empty = guest figures only, no GPU meter
export const HOSTMON_VM = envOr('HOSTMON_VM'); // this machine's VM id in that feed
export const VSCODE_TUNNEL = envOr('VSCODE_TUNNEL'); // `code tunnel` name for "Open in VS Code"; empty = no local VS Code button
export const SHARE_ORIGIN = process.env.SHARE_ORIGIN ?? PUBLIC_ORIGIN; // public site for /s/<token> links; set but empty = off
export const BUILD_VERSION = envOr('BUILD_VERSION'); // the release this image was built as (YYYY.MM.DD-N, baked in by scripts/release.sh); empty on a native install
export const UPDATE_CHANNEL = envOr('UPDATE_CHANNEL'); // edge | stable | pinned; shown in Settings (the updater, lib/updates.mjs, follows it)
// The in-app updater (docs/features/packaging.md "Updates"; lib/updates.mjs). It only runs in the Docker install, where the compose project has
// an `updater` sidecar: UPDATER_TOKEN (written to .env by the installers) says one is there. A native install has neither: nothing runs.
//   UPDATE_MODE auto (default: update by itself) | notify (only tell) | off (nothing). UPDATE_WINDOW "01:00-06:00" local time, or "any".
//   UPDATE_IDLE_MIN: with nothing busy this long, update outside the window too. BUILD_RELEASE_BASE / BUILD_RELEASE_RAW: the release
//   addresses (as install.sh), UPDATE_CHECK_MS: how often releases.json is read.
const UPDATER_TOKEN = envOr('UPDATER_TOKEN'); delete process.env.UPDATER_TOKEN; // read once and dropped from the env (like CLAUDE_RUNNER_TOKEN): no chat's shell may hold the key to the updater
export const updatesConfig = (env = process.env) => {
	const n = (v, d) => { const x = Number(v); return v !== undefined && v !== '' && Number.isFinite(x) && x >= 0 ? x : d; };
	const mode = ['auto', 'notify', 'off'].includes(env.UPDATE_MODE) ? env.UPDATE_MODE : 'auto';
	return { mode, token: env.UPDATER_TOKEN || (env === process.env ? UPDATER_TOKEN : ''), url: (env.UPDATER_URL || 'http://updater:3010').replace(/\/+$/, ''), window: env.UPDATE_WINDOW === undefined ? '01:00-06:00' : env.UPDATE_WINDOW,
		idleMin: n(env.UPDATE_IDLE_MIN, 30), checkMs: Math.max(1000, n(env.UPDATE_CHECK_MS, 3600_000)), tickMs: Math.max(200, n(env.UPDATE_TICK_MS, 60_000)), firstMs: n(env.UPDATE_FIRST_MS, 90_000),
		holdMaxMin: n(env.UPDATE_WAIT_MIN, 45), base: env.BUILD_RELEASE_BASE || '', raw: env.BUILD_RELEASE_RAW || '', notify: env.UPDATE_NOTIFY !== '0',
		keysDir: env.RELEASE_KEYS_DIR || '/opt/build/release-keys' /* the public keys releases are signed with (lib/release-sign.mjs) */ };
};
export const ACCOUNT_HINTS_RAW = envOr('ACCOUNT_HINTS'); // "account:regex,…": a project's account guessed from its path
// peers that may connect with no proxy in between (the Docker bridge gateway, or a LAN range when published on a LAN address)
export const DIRECT_ALLOW = envOr('DIRECT_ALLOW').split(',').map((s) => s.trim()).filter(Boolean);
/* ----- remote access (docs/features/remote-access.md, Ben 2026-12-15): a second listener for phones and other devices that always needs a
   paired device (lib/remote-access.mjs, lib/devices.mjs), and the Host check on every listener (lib/host-check.mjs) ----- */
const csv = (k) => envOr(k).split(',').map((s) => s.trim()).filter(Boolean);
// an origin as a browser shows it (scheme://host[:port], default port dropped), only http/https, no user or path; '' = not one
export const normOrigin = (s) => { try { const u = new URL(String(s).trim()); return /^https?:$/.test(u.protocol) && u.hostname && !u.username && !u.password ? `${u.protocol}//${u.host}`.toLowerCase() : ''; } catch { return ''; } };
// the remote listener's port (the Docker image will set 3011, published as ${BUILD_BIND}:${BUILD_REMOTE_PORT}:3011); 0 or unset = no remote listener
export const REMOTE_PORT = ((n) => (Number.isInteger(n) && n > 0 && n < 65536 ? n : 0))(Number(envOr('REMOTE_PORT', '0')));
// the addresses a phone opens (http://192.168.1.20:3011,...): the pairing QR codes offer them; the installer collects them (the container cannot see them)
export const REMOTE_URLS = [...new Set(csv('REMOTE_URLS').map(normOrigin).filter(Boolean))];
// the HOST port the remote listener is published on in Docker (compose's BUILD_REMOTE_PORT, which reaches the container through env_file .env);
// 0 = not set (the default publishes 3011 as 3011). Only for the pairing sheet's address hints when REMOTE_URLS is empty (lib/remote-access.mjs pairReach)
export const REMOTE_PUBLISHED_PORT = ((n) => (Number.isInteger(n) && n > 0 && n < 65536 ? n : 0))(Number(envOr('BUILD_REMOTE_PORT', '0')));
// compose's host address for the remote port (BUILD_BIND in .env, which reaches the container through env_file); '' = compose's default 127.0.0.1.
// Read only to tell the PC's Pair a device sheet that no phone can reach build yet (lib/remote-access.mjs pairBlocker), never to admit anyone
export const REMOTE_BIND = envOr('BUILD_BIND');
// the lan profile's primary certificate name (LAN_HOST in .env): build asks Caddy for its public root under this name (lib/local-ca.mjs)
export const LAN_HOST = envOr('LAN_HOST');
// where build asks for that root: Caddy's own https port on the compose network (default https://<REMOTE_TRUSTED_PROXY>:443); tests point it at a local Caddy
export const LOCAL_CA_ORIGIN = envOr('LOCAL_CA_ORIGIN');
// compose's profiles (COMPOSE_PROFILES in .env, through env_file): `tailscale` or `cloudflare` means a sidecar carries phones to the remote
// port even when BUILD_BIND keeps it off the network (lib/remote-access.mjs pairBlocker). Never admits anyone.
export const COMPOSE_PROFILES = csv('COMPOSE_PROFILES');
// optional: only these client addresses (IPv4 or CIDR) may use the remote listener at all (works natively and on Linux Docker; not on Docker Desktop)
export const REMOTE_ALLOW = csv('REMOTE_ALLOW');
// the local TLS proxy in front of the remote port (Caddy `tls internal`: its own container address), the only peer whose X-Forwarded-For/-Proto
// the remote listener believes; empty = none. Its own setting, not TRUSTED_PROXY: on Docker Desktop that may name the gateway every client comes from
export const REMOTE_TRUSTED_PROXY = csv('REMOTE_TRUSTED_PROXY');
// extra host names build answers to, besides IP addresses, localhost and the PUBLIC_ORIGIN, ORIGINS and REMOTE_URLS hosts (a LAN name, a local TLS name)
export const ALLOWED_HOSTS = csv('ALLOWED_HOSTS');
// set by the Docker image: the local port is for this PC only (a LAN-address Host there is refused) and DIRECT_ALLOW should name the gateway alone
export const IN_DOCKER = envOr('BUILD_IN_DOCKER') === '1';
// the Cloudflare Tunnel option (Ben, 2026-12-18; lib/cf-access.mjs): the cloudflared container's address (also in REMOTE_TRUSTED_PROXY); every
// request from it must carry a valid Cloudflare Access token for team CF_ACCESS_TEAM and application audience CF_ACCESS_AUD, or is refused.
// CF_ACCESS_CERTS_URL only for tests (default https://<team>.cloudflareaccess.com/cdn-cgi/access/certs).
// In Docker it defaults to the fixed compose address 172.29.88.248 (review, 2026-12-18: a hand-edited .env without it had no check at all);
// that address exists only when the cloudflare profile runs.
export const CLOUDFLARE_PROXY = envOr('CLOUDFLARE_PROXY') || (IN_DOCKER ? '172.29.88.248' : '');
// announce: the boot warning about a missing team or audience only when Cloudflare is configured at all (not on every Docker install's default address)
export const CF_ACCESS = { team: envOr('CF_ACCESS_TEAM'), aud: envOr('CF_ACCESS_AUD'), certsUrl: envOr('CF_ACCESS_CERTS_URL'), announce: Boolean(envOr('CLOUDFLARE_PROXY') || envOr('CF_ACCESS_TEAM') || envOr('CF_ACCESS_AUD') || COMPOSE_PROFILES.includes('cloudflare')) };
// Ben's default (2026-12-15): DIRECT_ALLOW listing more than the Docker gateway is warned about at boot, and build still starts
export const directAllowWarning = (list = DIRECT_ALLOW, inDocker = IN_DOCKER) => (inDocker && (list.length > 1 || list.some((e) => e.includes('/')))
	? `[remote] DIRECT_ALLOW lists ${list.join(', ')}: in Docker it should name only the bridge gateway. Every address on it uses build with no login; pair phones on the remote port instead (docs/features/remote-access.md).` : '');
// the Pi's "signed in" header secret (lib/gate.mjs); read once and dropped from the env, so nothing build starts inherits it
export const PROXY_GATE = makeGate(envOr('PROXY_GATE_SECRET'));
delete process.env.PROXY_GATE_SECRET;
// who may use this instance once signed in (audit #40): the owner's Google emails, as the Pi forwards them (lib/gate.mjs takeUser).
// Empty = no check, the proxy's sign-in list alone decides (test instances, packaged installs without the header).
export const OWNER_EMAILS = emailList(envOr('OWNER_EMAILS'));
export const CHAT_SLICE = envOr('CHAT_SLICE', 'build-chats.slice'); // systemd slice for each chat's scope
// host mode: the runner's Unix socket; set = every claude build starts runs on the host through it (lib/runner.mjs)
// tcp://HOST:PORT instead = the Windows runner (runner/windows/build-runner.mjs) over TCP, which needs CLAUDE_RUNNER_TOKEN
export const runnerSocket = (env = process.env) => env.CLAUDE_RUNNER || null;
export const winRunner = (env = process.env) => /^tcp:\/\//.test(env.CLAUDE_RUNNER || ''); // the Windows runner (host mode over TCP): where the Windows-only handling applies (lib/host-chat.mjs)
// The control socket's TCP door for chats on the Windows host (lib/ctl-tokens.mjs, docs/features/packaging.md): only with the Windows runner
// and a CTL_TCP_PORT (compose.host-windows.yaml sets it). port = where the container listens (bind: CTL_TCP_BIND, default every interface of
// the container, which the compose file publishes on the host's 127.0.0.1 only); hostPort = the port the Windows side connects to.
export const ctlTcp = (env = process.env) => {
	const port = Number(env.CTL_TCP_PORT) || 0;
	return { on: winRunner(env) && port > 0 && port < 65536, port, bind: env.CTL_TCP_BIND || '0.0.0.0', hostPort: Number(env.CTL_TCP_HOST_PORT) || port };
};
// read once and dropped from the env (like PROXY_GATE_SECRET), so no chat, script or tool build starts inherits it
const RUNNER_TOKEN = envOr('CLAUDE_RUNNER_TOKEN');
delete process.env.CLAUDE_RUNNER_TOKEN;
export const runnerToken = () => RUNNER_TOKEN;
// scheduled jobs: cjob (its files and systemd timers) or build's own runner (lib/jobs-builtin.mjs); default cjob only when CJOB_JOBS is set
export const JOBS_BACKEND = envOr('JOBS_BACKEND', process.env.CJOB_JOBS ? 'cjob' : 'builtin');
// builtin: one folder per job; empty = DATA_DIR/jobs. A test instance takes a JOBS_DIR only under /tmp: a chat shell inherits the live
// unit's (the real jobs folder), and a test server's Save or Pause would then edit real jobs (found 2026-12-01).
export const JOBS_DIR = ((v) => (v && TEST && !path.resolve(v).startsWith('/tmp/') ? '' : v))(envOr('JOBS_DIR'));
export const JOBS_READ_TIMEOUT_MS = Math.max(500, Number(envOr('JOBS_READ_TIMEOUT_MS', '8000')) || 8000); // a read of the jobs folder (it may be on a share) that takes longer is abandoned: the server carries on from memory and the cache
export const JOBS_RELOAD_MS = Math.max(5000, Number(envOr('JOBS_RELOAD_MS', '60000')) || 60000); // the clock re-reads the folder at most this often (the watcher drives it in between)
// a job.toml without a runner line: "cjob" (cjob's timer; the default while cjob runs jobs) or "build" (build-job's timer). the maintainer's server sets
// "build" when cjob is retired (wave 7 of docs/research/2026-12-01-cjob-to-builtin-scheduler.md), so a new job gets build's timer
export const JOBS_RUNNER_DEFAULT = envOr('JOBS_RUNNER_DEFAULT', 'cjob') === 'build' ? 'build' : 'cjob';
export const JOBS_CLOCK = process.env.JOBS_CLOCK ? !['0', 'systemd'].includes(process.env.JOBS_CLOCK) : !TEST; // builtin: the server runs schedules itself (a test instance only with JOBS_CLOCK=1)
// JOBS_CLOCK=systemd (lane 2): the server runs no schedule; it writes one systemd timer per job with runner = "build" and the timer runs
// tools/build-job.mjs exec, so jobs fire while build is down (lib/jobs-systemd.mjs). A test instance syncs only into an explicit JOBS_UNIT_DIR.
export const JOBS_SYSTEMD = process.env.JOBS_CLOCK === 'systemd' && (!TEST || Boolean(process.env.JOBS_UNIT_DIR));
// where the unit files go, their name prefix (build-job: build-job@.service, build-job-<name>.timer, build-jobs.slice) and the installed app the units run
export const jobsUnitConfig = (env = process.env, home = homedir()) => ({
	unitDir: env.JOBS_UNIT_DIR || path.join(home, '.config/systemd/user'),
	prefix: env.JOBS_UNIT_PREFIX || 'build-job',
	appDir: env.JOBS_APP_DIR || path.join(home, '.local/opt/build/app'),
	nasProbe: NAS_PROBE, cjobState: CJOB_STATE, accounts: env.ACCOUNTS || '', runnerDefault: JOBS_RUNNER_DEFAULT, // carried into the generated unit's Environment so a timer run behaves like the server
	node: env.JOBS_NODE || '/usr/bin/node', // the unit's ExecStart needs an absolute path
	takeover: env.JOBS_UNIT_TAKEOVER === '1', // move units whose template names another DATA_DIR (lib/jobs-systemd.mjs unitOwner)
});
// ACCOUNTS ("name:dir,name:dir"; an empty dir = Claude Code's default ~/.claude) as [{ name, dir }]: the same reading as lib/chat.mjs's, for build-job,
// which has no chat manager. A claude job's account and config folder come from it (lib/jobs-builtin.mjs accountOf).
export const parseAccounts = (spec = process.env.ACCOUNTS || 'personal:', home = homedir()) => (String(spec).split(',').map((x) => x.trim()).filter(Boolean).map((x) => { const i = x.indexOf(':'); const dir = i < 0 ? '' : x.slice(i + 1); return { name: i < 0 ? x : x.slice(0, i), dir: dir ? dir.replace(/^~(?=\/)/, home) : null }; }));
// build-job (a CLI with no server) finds the same folders the server does; the control socket is build-mcp's default, for the best-effort {t:'jobs'} poke
export const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(import.meta.dirname, '..', 'data')); // build's state (server.mjs reads the same variable); tools/ use this
export const DATA_DIR_SET = Boolean(process.env.DATA_DIR); // false = DATA_DIR above is only the default folder beside the code
export const CJOB_STATE = process.env.CJOB_STATE || ''; // cjob's state dir (runs/<name>/); empty = no cjob here, so the importer and jobs-parity's double-run check do nothing
export const NAS_PROBE = process.env.NAS_PROBE || ''; // a command that exits 0 while the NAS answers; jobs with needs_nas = true skip quietly when it fails; empty = no check
export const SECRET_RAM_DIR = process.env.SECRET_RAM_DIR || path.join(process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid?.() ?? 1000}`, 'build-secrets'); // RAM-only secret forms (lib/secrets.mjs ramFolder): tmpfs, never on disk
export const QT_MUSE = process.env.QT_MUSE ? process.env.QT_MUSE !== '0' : !TEST; // the empty Quick thought sheet's haiku and suggested chat (lib/muse.mjs): off with 0, off on a test instance unless 1
export const QT_MUSE_MODEL = process.env.QT_MUSE_MODEL || 'haiku';
export const VAULT_LOCAL_APPROVE = process.env.VAULT_LOCAL_APPROVE === '1'; // test instances only: let a request from this machine approve a vault card or grant a secret (live: never, a chat's curl would be such a request)
export const VAULT_SUDO_POLL_MS = Math.max(0, Number(process.env.VAULT_SUDO_POLL_MS ?? 2000)); // how often build asks the vault for sudo requests waiting for Face ID (lib/vaultsudo.mjs); 0 = never
export const VAULT_SOCKET = process.env.VAULT_SOCKET || '/run/build-vault/vault.sock'; // the secrets vault daemon (lib/vault.mjs; build-vault, its own system user); absent = the vault tools say it is not running
export const CTL_SOCKET = process.env.BUILD_CTL_SOCKET ?? (process.env.XDG_RUNTIME_DIR ? path.join(process.env.XDG_RUNTIME_DIR, 'build-ctl.sock') : '');

// Share from the phone (lib/share-upload.mjs, routes/share-upload.mjs; docs/features/file-viewer.md): the biggest single file a share may hold, in bytes
export const SHARE_MAX = Math.max(1, Number(process.env.SHARE_MAX) || 2 * 1024 ** 3);
// a file attached to a message (POST /api/sessions/:id/uploads, lib/uploads.mjs; issue #169): the biggest one, in bytes
export const UPLOAD_MAX_BYTES = Math.max(1, Number(process.env.UPLOAD_MAX_BYTES) || 4 * 1024 ** 3);
// the Quick thought goes to the concierge chat; '0' (test instances) sends it to the board instead, so a test never starts a concierge turn
export const THOUGHT_CONCIERGE = process.env.THOUGHT_CONCIERGE !== '0';
// the iPhone app's widgets (lib/widget.mjs, Ben 2026-12-07): rows in the snapshot, the least time between two quiet pushes, and how long
// a change settles first (also the most often the sidebar list is read for it: one list per settle at most). WIDGET_PUSH=0 sends none (GET /api/widget still answers).
export const widgetConfig = (env = process.env) => ({ on: env.WIDGET_PUSH !== '0', n: Math.max(1, Math.min(12, Number(env.WIDGET_ROWS) || 8)), gapMs: Math.max(1000, Number(env.WIDGET_PUSH_GAP_MS) || 60_000), settleMs: Math.max(50, Number(env.WIDGET_SETTLE_MS) || 10_000) });
// UnifiedPush for the Android app (lib/unifiedpush.mjs, Ben 2026-12-14): the endpoint URLs the app registers come from a client, so only https hosts
// on this comma list are ever contacted (e.g. UNIFIEDPUSH_HOSTS=ntfy.example.com). Empty = Android push off. UNIFIEDPUSH_ALLOW_HTTP=1 (tests only)
// also accepts http endpoints on the list, and lets a non-live instance send to them.
// the native apps' update feeds (routes/app.mjs): one flat folder per app under DATA_DIR, filled by that app's release step
export const appFeedDirs = (dataDir) => ({ mac: path.join(dataDir, 'mac-app'), windows: path.join(dataDir, 'windows-app') });
// The push relay (lib/pushrelay.mjs, push-relay/; Ben 2026-12-23): Apple Push to the iPhone and Mac apps for a server without the app's APNs key,
// through a relay the app's publisher runs, end-to-end encrypted. PUSH_RELAY_URL = its origin (https). Empty = off. PUSH_RELAY_ALLOW_HTTP=1 (tests only).
export const pushRelayConfig = (env = process.env) => {
	let url = null;
	try { const u = new URL(String(env.PUSH_RELAY_URL || '').trim()); if (u.protocol === 'https:' || (env.PUSH_RELAY_ALLOW_HTTP === '1' && u.protocol === 'http:')) url = u.origin; } catch {}
	return { url, allowHttp: env.PUSH_RELAY_ALLOW_HTTP === '1' };
};
export const unifiedpushConfig = (env = process.env) => ({ hosts: String(env.UNIFIEDPUSH_HOSTS || '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean), allowHttp: env.UNIFIEDPUSH_ALLOW_HTTP === '1' });
// Claude sign-in expiry monitor (lib/login-expiry.mjs; Ben, 2026-12-11): first check shortly after boot, then every 6 h. A test instance does not run it
// (it would ask the real claude binary) unless LOGIN_EXPIRY=1; LOGIN_EXPIRY=0 turns it off live. LOGIN_EXPIRY_NOTIFY=0 keeps the checks but sends no push.
const numOr = (v, d) => { const n = v === undefined || v === '' ? NaN : Number(v); return Number.isFinite(n) ? n : d; }; // '' or garbage = the default
// how much of each paired machine's transcripts build copies for search (lib/remote-search.mjs): MACHINE_SEARCH_MB, default 1024, 0 = none
// a paired machine's chats in the list (issue #47): its newest MACHINE_LIST_MAX transcripts (default 1000, at least 50); Settings →
// Machines says when there are more. MACHINE_CACHE_MB: the copies of opened transcripts build keeps per machine (default 512), oldest
// opened first out
export const machineListMax = (env = process.env) => Math.max(50, Math.floor(numOr(env.MACHINE_LIST_MAX, 1000)));
export const machineCacheBytes = (env = process.env) => Math.max(16, numOr(env.MACHINE_CACHE_MB, 512)) * (1 << 20);
export const machineSearchBytes = (env = process.env) => { const n = numOr(env.MACHINE_SEARCH_MB, 1024); return (n >= 0 ? n : 1024) * (1 << 20); };
export const loginExpiryConfig = (env = process.env) => ({ on: env.LOGIN_EXPIRY ? env.LOGIN_EXPIRY !== '0' : !isTest(env) && !env.NODE_TEST_CONTEXT, firstMs: Math.max(0, numOr(env.LOGIN_EXPIRY_FIRST_MS, 60_000)), everyMs: Math.max(1000, numOr(env.LOGIN_EXPIRY_EVERY_MS, 6 * 3600_000)) });
