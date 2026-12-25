// build: a phone-first chat interface to Claude Code, on the Agent SDK.
// (A terminal-in-the-browser prototype lived next to it for a day. Sean tried both on
// 2026-09-17 and chose chat; the terminal was removed. /login after an expired Claude
// login was the one thing that still needed a real terminal; since 2026-10-01 the page
// does it through `claude auth login`, see lib/login.mjs.)
//
// This is a remote shell as `sean`. It listens on 127.0.0.1 only, sits behind
// Caddy on the tailnet, and additionally refuses every tailnet device that is
// not on ALLOW_IPS (the original author's round 2: his laptop and phone; a second phone added 2026-10-13).

import { Wakes } from './lib/wakes.mjs'; import { recordInterrupted, startRestartWakes } from './lib/restart-wakes.mjs';
import { sessionsRoutes } from './routes/sessions.mjs'; import { machinesRoutes } from './routes/machines.mjs'; import { wireMachines } from './lib/machines-wire.mjs'; import { putNewMachine } from './lib/machine-projects.mjs'; import { putNewMode, newModeOf } from './lib/new-mode.mjs'; import { PrWatch } from './lib/pr-watch.mjs';
import http from 'node:http';
import { promises as fs, mkdirSync, existsSync, readdirSync, statSync, readFileSync, realpathSync, unlinkSync, chmodSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { MIME, HttpError, CSP, CSP_VOICE, SECURE, json, body, file, sendKept, sse, setPageVersion, setBeatExtra, Routes, pageHtml, versionedPath, keepVersion, keptFile } from './lib/http.mjs'; import { serve3d } from './lib/vendor3d.mjs'; // the viewer's 3D preview libraries under /vendor/3d/
import { jobsRoutes } from './routes/jobs.mjs';
import { vscodeRoutes } from './routes/vscode.mjs';
import { hostRoutes } from './routes/host.mjs';
import { fontRoutes } from './routes/font.mjs';
import { authRoutes } from './routes/auth.mjs';
import { pushRoutes } from './routes/push.mjs'; import { widgetRoutes } from './routes/widget.mjs'; import { WidgetFeed } from './lib/widget.mjs';
import { voicesRoutes } from './routes/voices.mjs';
import { termRoutes } from './routes/term.mjs';
import { desktopRoutes } from './routes/desktop.mjs'; import { remoteRoutes } from './routes/remote.mjs'; import { vaultPageRoutes } from './routes/vault-page.mjs'; import { startSudoWatch } from './lib/vaultsudo.mjs';
import { appRoutes } from './routes/app.mjs';
import { boardRoutes } from './routes/board.mjs';
import { vizRoutes } from './routes/viz.mjs';
import { prefsRoutes } from './routes/prefs.mjs';
import { feedRoutes } from './routes/feed.mjs';
import { meetingRoutes } from './routes/meeting.mjs';
import { AudioStore, Retranscriber } from './lib/meeting-audio.mjs';
import { meetingsRoutes } from './routes/meetings.mjs';
import { MeetingRecords } from './lib/meeting-records.mjs';
import { MeetingHosts } from './lib/meeting-host.mjs'; import { SideChats } from './lib/sidechats.mjs';
import { voiceRoutes } from './routes/voice.mjs';
import { filesRoutes } from './routes/files.mjs'; import { attachedPic } from './lib/picsize.mjs';
import { followsRoutes } from './routes/follows.mjs';
import { conciergeRoutes } from './routes/concierge.mjs';
import { previewsRoutes } from './routes/previews.mjs';
import { searchRoutes } from './routes/search.mjs'; import { outboxRoutes, outboxFor } from './routes/outbox.mjs'; import { RecentFiles } from './lib/recent-files.mjs'; import { drainWriters, crashStop, stateWriters } from './lib/shutdown.mjs'; // + the Quick thought search's send with Undo
import { shareRoutes } from './routes/share.mjs'; import { shareUploadRoutes } from './routes/share-upload.mjs';
import { restartRoutes } from './routes/restart.mjs'; import { updatesRoutes } from './routes/updates.mjs'; import { startUpdates } from './lib/updates.mjs'; import { startHostClaude } from './lib/claude-version.mjs';
import { pinsRoutes } from './routes/pins.mjs'; import { sectionsRoutes } from './routes/sections.mjs'; import { Sections } from './lib/sections.mjs';
import { projectsRoutes } from './routes/projects.mjs';
import { usageRoutes } from './routes/usage.mjs';
import { meRoutes } from './routes/me.mjs';
import { modelsRoutes } from './routes/models.mjs';
import { micsRoutes } from './routes/mics.mjs';
import { toolsRoutes } from './routes/tools.mjs';
import { promptsRoutes } from './routes/prompts.mjs'; import { sharedNotesAt } from './lib/prompts.mjs';
import { sharedPromptRoutes } from './routes/shared-prompt.mjs';
import { accountsRoutes } from './routes/accounts.mjs';
import { memoryRoutes } from './routes/memory.mjs'; import { recapRoutes } from './routes/recap.mjs'; import { releaseNotesRoutes } from './routes/release-notes.mjs'; import { wireReleaseNotes } from './lib/release-notes.mjs'; import { askModel } from './lib/autoname.mjs';
import { Store, loadState, loadStateSync, onStateNotice } from './lib/store.mjs';
import { ChatManager, projectName, setScratch, ACCOUNTS, DEFAULT_ACCOUNT, accountEnv, inAccount, maxWorking, setMaxWorking } from './lib/chat.mjs';
import { Auth } from './lib/auth.mjs';
import { Push } from './lib/push.mjs';
import { ClaudeLogin } from './lib/login.mjs'; import { startLoginExpiry } from './lib/login-expiry.mjs';
import { Voice, SHORTCUT_PATHS, shortcutGate, setVoicePush } from './lib/voice.mjs';
import { Notifier, inQuiet } from './lib/notify.mjs';
import { AppStream } from './lib/appstream.mjs'; import { Apns, findKey } from './lib/apns.mjs'; import { unifiedPushFor } from './lib/unifiedpush.mjs'; import { pushRelayFor } from './lib/pushrelay.mjs';
import { Meeting } from './lib/meeting.mjs';
import { Voices } from './lib/voices.mjs';
import { Watcher, ME } from './lib/meeting-watch.mjs';
import { wireInsights } from './lib/meeting-insights.mjs';
import { Keeper } from './lib/meeting-minutes.mjs'; import { extra as notesExtra } from './lib/task-notes.mjs'; import { setupGlossary } from './lib/meeting-glossary.mjs';
import { Mics } from './lib/mics.mjs';
import * as FV from './lib/files.mjs';
import * as SP from './lib/shared-prompt.mjs';
import { Board } from './lib/board.mjs';
import { Search, tokens } from './lib/search.mjs';
import { findConcierge, updateNote, finalAnswer, sendThought } from './lib/concierge.mjs'; import { makeFind } from './lib/find.mjs'; import { semanticFor, semRow } from './lib/semantic.mjs'; import { ConciergeNotes, followRow } from './lib/concierge-notes.mjs'; import { FileCarry } from './lib/file-carry.mjs';
import { appLinkInit, sawApp, chatLink, appInUse } from './lib/applink.mjs'; import { openDoor } from './lib/ctl-tokens.mjs';
import { prWatchConfig, ctlTcp, MINUTES_MODELS, isLive, tunnelConfig, desktopConfig, remoteConfig, DIRECT_ALLOW as DIRECT, OWNER_EMAILS, PUBLIC_ORIGIN, PUSH_SUBJECT, SHARE_ORIGIN, PROXY_GATE, REMOTE_PORT, REMOTE_PUBLISHED_PORT, REMOTE_URLS, REMOTE_ALLOW, REMOTE_TRUSTED_PROXY, REMOTE_BIND, LAN_HOST, LOCAL_CA_ORIGIN, COMPOSE_PROFILES, CLOUDFLARE_PROXY, CF_ACCESS, ALLOWED_HOSTS, IN_DOCKER, directAllowWarning, VAULT_SUDO_POLL_MS, widgetConfig, unifiedpushConfig, pushRelayConfig, appFeedDirs, THOUGHT_CONCIERGE, BUILD_VERSION, UPDATE_CHANNEL } from './lib/config.mjs';
import { hostStats } from './lib/hoststats.mjs'; import { startWallPower, powerRatePut } from './lib/wallpower.mjs'; // wall power from Home Assistant beside the meters (off unless WALL_POWER_* are set)
import { vizSnapshot, NetLedger } from './lib/viz.mjs';
import { History } from './lib/vizhist.mjs';
import { askState } from './lib/askreply.mjs';
import { BgReplies } from './lib/bgreply.mjs';
import { Follows } from './lib/follows.mjs';
import { makeJobs, NAME_RE as JOB_NAME } from './lib/jobs-backend.mjs';
import { Terminals, NAME_RE as TERM_NAME } from './lib/term.mjs';
import { Desktops, ID_RE as DESK_ID } from './lib/desktop.mjs'; import { TunnelDesk } from './lib/tunnel-desk.mjs'; import { Remotes } from './lib/remoteconnect.mjs'; import { vaultLogins } from './lib/remote-vault.mjs';
import { bridge as wsBridge, refuse as wsRefuse, refuse as refuseWs } from './lib/wsbridge.mjs'; import { allowed as ipAllowed, isLoopback, listWarnings as allowListWarnings } from './lib/ipallow.mjs'; import { takeUser, signedIn, whoTag, notOwnerMsg, ownerNote } from './lib/gate.mjs'; import { makeHostCheck, localOnlyRefused, hostGuard } from './lib/host-check.mjs'; import { Devices } from './lib/devices.mjs'; import { remoteAccess, listenRemote, pairUrls, pairReach, pairBlocker, trustedProxyWarnings } from './lib/remote-access.mjs'; import { localCa } from './lib/local-ca.mjs'; import { cfGate } from './lib/cf-access.mjs'; import { devicesRoutes } from './routes/devices.mjs'; // remote access (docs/features/remote-access.md)
import { Shares, Suggestions, shareHandler, shareFiles } from './lib/share.mjs'; import { ShareItems, Audit } from './lib/share-items.mjs'; import { shareItemRoutes } from './routes/share-items.mjs'; // links to one reply or one file (Ben, 2026-12-10)
import { ShareDesks } from './lib/share-desk.mjs';
import { Tools, makeProbe } from './lib/tools.mjs'; import { pluginCost } from './lib/plugin-cost.mjs'; import { Plugins, profilePlugins } from './lib/plugins.mjs'; import { claudeRun } from './lib/runner.mjs'; import { askCommands } from './lib/commands.mjs'; import { isRemote } from './lib/machine.mjs'; import { mcpStatusTo } from './lib/machine-tools.mjs';
import { chatSpawner } from './lib/scope.mjs';
import { query as sdkQuery } from '@anthropic-ai/claude-agent-sdk';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3009);
// Ben's box (2026-11-06): the TLS proxy is Caddy on the router (192.168.1.1), not on this machine, so the app may bind the
// LAN address. Then only loopback and TRUSTED_PROXY may connect at all (anything else is dropped before routing), and
// only TRUSTED_PROXY's X-Forwarded-For is believed.
const HOST = process.env.HOST || '127.0.0.1';
const TRUSTED_PROXY = (process.env.TRUSTED_PROXY || '').split(',').map((s) => s.trim()).filter(Boolean);
const DATA = path.resolve(process.env.DATA_DIR || path.join(HERE, 'data'));
const PUBLIC = path.join(HERE, 'public');
const HOME = os.homedir();
const PROJECTS = process.env.PROJECTS_DIR || path.join(HOME, 'projects');
const SCRATCH = process.env.SCRATCH_DIR || path.join(HOME, 'projects', 'build', 'scratch');
// ALLOW_IPS: exact IPv4 addresses or CIDR ranges (192.168.1.0/24), comma-separated
const ALLOW = (process.env.ALLOW_IPS || '').split(',').map((s) => s.trim()).filter(Boolean);
const allowed = (addr, list = ALLOW) => ipAllowed(addr, list); // exact addresses or IPv4 CIDRs (lib/ipallow.mjs; isLoopback comes from there too)
const ORIGINS = new Set((process.env.ORIGINS || `${PUBLIC_ORIGIN},http://127.0.0.1:${PORT},http://localhost:${PORT}`).split(','));
// DNS rebinding (lib/host-check.mjs): every listener but the control socket answers only to IP addresses, localhost and these names
const hostOk = makeHostCheck({ names: [PUBLIC_ORIGIN, ...ORIGINS, ...REMOTE_URLS, ...ALLOWED_HOSTS] });
const hostRefused = (req, who) => (who.ctl ? '' : !hostOk(req.headers.host) ? 'Unknown host name: build answers only to its own addresses (if this name is one of them, add it to ALLOWED_HOSTS).' : IN_DOCKER && who.direct && localOnlyRefused(req.headers.host) ? 'This port is for this PC only. To use build from a phone, pair it on the remote address (Settings, Phones and other devices).' : '');

// If this server is ever started from inside a Claude Code session (a test run, or Sean
// asking Claude to restart it), it inherits that session's identity: CLAUDE_CODE_CHILD_SESSION
// makes every claude we spawn think it is a nested child, and it silently stops saving
// transcripts. Sessions started here must be top-level, so drop the lot.
for (const k of Object.keys(process.env)) if (k === 'CLAUDECODE' || k === 'CLAUDE_PID' || k === 'CLAUDE_EFFORT' || k.startsWith('CLAUDE_CODE_')) delete process.env[k];
const dataLock = await lockDataDir(DATA, { info: { port: PORT, host: HOST } }); if (dataLock.busy) { console.error(`[data lock] ${busyMessage(DATA, dataLock.other)}`); process.exit(75); } // one server per DATA_DIR, taken before any state is read (lib/data-lock.mjs): a second server on a folder a live one holds exits 75; a dead one's lock is replaced (the kernel drops it with the process)
mkdirSync(SCRATCH, { recursive: true });
setScratch(SCRATCH);
const store = new Store(path.join(DATA, 'meta.json')), sections = new Sections(store); // sections: the sidebar's own categories (lib/sections.mjs)
const chat = new ChatManager({ store, dataDir: DATA, warmCwd: HOME });
// the sidebar search's index of transcript text (lib/search.mjs): a worker thread, cache in DATA_DIR/cache/search, filled 20 s after boot
const search = new Search(path.join(DATA, 'cache', 'search'));
const searchRow = (r) => ({ id: r.id, file: r.file, title: r.title, project: r.project, account: r.account, firstPrompt: r.firstPrompt, last: r.last }); const semantic = semanticFor(DATA, { chat, searchRow }), finder = makeFind({ chat, search, searchRow, semantic, semRow, tokens }); // one meaning index and one Quick thought search, shared by GET /api/find and the board's router (lib/board-route.mjs)
if (process.env.SEARCH_WARM !== '0') setTimeout(() => chat.searchRows(true).then((rows) => search.warm(rows.map(searchRow))).catch(() => {}), 20_000).unref();
// limit: the page takes the best 80; buildctl list_chats asks for more, since it filters the hits by time/project after
async function searchSessions(q, all, limit = 80) {
	const rows = await chat.searchRows(all), r = await search.query(rows.map(searchRow), String(q || '').slice(0, 200), Math.max(1, Math.min(Number(limit) || 80, 5000)));
	if (r.error) return { error: r.error };
	const byId = new Map(rows.map((x) => [x.id, x]));
	return { rows: r.hits.map((h) => { const { file, ...row } = byId.get(h.id); return { ...row, hit: h.snip, fuzzy: h.fuzzy }; }), total: r.total, pending: r.pending };
}
// Voice mode (Ben, 2026-11-14): the /voice/ page and the Siri Shortcut's /api/voice/ask. See lib/voice.mjs.
const voice = new Voice({ chat, store, sections, file: path.join(DATA, 'voice.json'), account: DEFAULT_ACCOUNT, projects, keepAudio: () => PREFS?.keepVoiceAudio !== false });
// Meeting mode (Ben, 2026-11-17; lib/meeting.mjs): a live transcript beside any chat, handed to Claude with each message; known voices (2026-11-19, lib/voices.mjs) name its speakers
const voices = new Voices(path.join(DATA, 'voices.json'));
const meeting = chat.meeting = new Meeting({ dir: path.join(DATA, 'meetings'), stt: (buf) => voice.stt(buf), voices, audio: new AudioStore({ dir: path.join(DATA, 'meetings') }), keepDefault: () => PREFS?.keepAudio }); // kept audio (Ben, 2026-12-01; lib/meeting-audio.mjs)
// the meeting watcher (Ben, 2026-11-18): a small model raises cards in the panel when he is asked something etc. (lib/meeting-watch.mjs)
meeting.openCards = (id) => watcher.open(id);
// meetings as records (Ben, 2026-11-30; lib/meeting-records.mjs): each stretch of a chat's transcript is a meeting with its own folder under DATA_DIR/meetings/<project>/
const records = new MeetingRecords({ dir: path.join(DATA, 'meetings'), meeting, info: (id) => { const m = store.session(id) || {}, v = chat.views.get(id); return { title: m.title || v?.sdkTitle || null, project: m.meetingProject || projectName(m.cwd || v?.cwd || '') }; } });
const hosts = new MeetingHosts({ chat, store, meeting, records, home: HOME, projects: PROJECTS, fallback: SCRATCH, account: DEFAULT_ACCOUNT }); // meetings without a chat (lib/meeting-host.mjs): swept at boot and every 30 min
records.init().then(() => hosts.sweep()).catch(() => {}); setInterval(() => hosts.sweep().catch(() => {}), 30 * 60_000).unref(); if (VAULT_SUDO_POLL_MS) startSudoWatch({ chat, ms: VAULT_SUDO_POLL_MS, log: (m) => console.error('[vault]', m) }); // Face ID sudo cards (lib/vaultsudo.mjs)
records.onEvent = (id, ev) => { const s = meeting.m.get(id); if (s) meeting.emit(s, ev); }; // the panel learns which meeting it is in
records.retranscriber = new Retranscriber({ meeting, records, audio: meeting.audio, svc: meeting.svc, prompt: async (rec) => { await glossary.load(rec.project).catch(() => {}); return glossary.sttPrompt(rec.project); } }); // Re-transcribe hears with the project's spelling list too records.init();
const glossary = setupGlossary({ DATA, PROJECTS, HOME, ACCOUNTS, voices, meeting, records }); const keeper = new Keeper({ meeting, records, isOn: (id) => Boolean(store.session(id)?.meeting), pref: () => PREFS?.minutesModel, extra: () => notesExtra((id) => chat.prompts.segment(id)?.text, 'minutes-extra'), glossary }); // minutes keeper (lib/meeting-minutes.mjs): live minutes, final pass at End & summarize
// context-aware watcher and insights (Ben, 2026-12-02; lib/meeting-insights.mjs): a cached context brief, and a read-only research helper for the watcher's lookups
const { brief, insights } = wireInsights({ records, cwdOf: (id) => store.session(id)?.cwd || chat.views.get(id)?.cwd || '', projectName, projectsRoot: PROJECTS, home: HOME, scratch: SCRATCH, accountDirs: () => ACCOUNTS.map((a) => a.dir), about: async (p) => (await board.projectsFile.read())[p]?.about, enabled: () => PREFS?.meetingInsights !== false, env: () => accountEnv(DEFAULT_ACCOUNT), glossary, me: ME, namesOf: (id) => { const m = meeting.get(id); return [...m.lines.map((l) => l.who), ...Object.values(m.names || {})]; } });
const watcher = new Watcher({ meeting, isOn: (id) => Boolean(store.session(id)?.meeting), ctx: brief, insights });
// which microphones feed each chat's conversation or meeting (Ben, 2026-11-18; lib/mics.mjs): the chat page's status, every
// conversation stream's status event and the meeting panels hear of each change
const mics = chat.mics = new Mics({ onChange: (id) => {
	chat.views.get(id)?.pushStatus();
	const s = meeting.m.get(id); if (s) meeting.emit(s, { t: 'mics', mics: mics.list(id) });
} });

// The page stays open on Sean's phone for days. Every stream says which build of the
// page is current; a page running an older one reloads itself once nothing is unsent.
const vizLedger = new NetLedger(path.join(DATA, 'viz-net.json')); // every network call the chats made, per site, for good (lib/viz.mjs)
setInterval(() => { vizSnapshot(chat, { ledger: vizLedger }).catch(() => {}); }, Number(process.env.VIZ_LEDGER_MS || 60_000)).unref(); // also with no visualizer open, so nothing is missed
// every file every chat ever touched, digested per transcript in the background (lib/vizhist.mjs); the visualizer's history slider
const vizHist = new History({ dir: path.join(DATA, 'cache', 'vizhist'), list: () => chat.sessions(), pathFor: (id, cwd, account) => chat.pathFor(id, cwd, account), titleOf: (id) => store.session(id)?.title || null,
	// is each still a file? (folders are left to the map's own folder nodes.) Eight stats at a time, three seconds in all, and it
	// stops asking the moment a batch is slow: a stalled NAS must not fill the thread pool behind the rest of the server
	exists: async (paths) => { const out = paths.map(() => true), end = Date.now() + 3000; for (let i = 0; i < paths.length && Date.now() < end; i += 8) { const done = await Promise.race([Promise.all(paths.slice(i, i + 8).map((p, k) => fs.stat(p).then((st) => { out[i + k] = !st.isDirectory(); }, (e) => { out[i + k] = !(e?.code === 'ENOENT' || e?.code === 'ENOTDIR'); }))).then(() => true), new Promise((r) => setTimeout(() => r(false), 1500))]); if (!done) break; } return out; },
	log: (m) => console.log(m) });
// what deploy.sh installed (DEPLOY dir/.deployed.json: commit, branch, dirty), read once at boot (architecture review, 2026-11-25)
const DEPLOYED = (() => { try { const d = JSON.parse(readFileSync(path.join(HERE, '.deployed.json'), 'utf8')); return { commit: d.commit || null, branch: d.branch || null, dirty: Boolean(d.dirty) }; } catch { return {}; } })(); setDeployedCommit(DEPLOYED.commit); // the Settings version of a native install // state-ok: written by the deploy, read only here
let versionCache = { key: '', version: 'dev', asked: 0 }; // asked: when a /v/ miss last made pageVersion() look again (at most once a second)
function pageVersion() { versionCache.asked = Date.now();
	// the page's own ES modules (public/js/*.js) count too, so open pages reload when one changes; voice/, viz/ and the other pages do not
	const mods = (() => { try { return readdirSync(path.join(PUBLIC, 'js')).filter((f) => f.endsWith('.js')).sort().map((f) => path.join('js', f)); } catch { return []; } })();
	const files = ['index.html', 'app.js', 'tokens.css', 'app.css', 'sw.js', ...mods].map((f) => path.join(PUBLIC, f)).filter(existsSync);
	const key = files.map((f) => statSync(f).mtimeMs).join(':');
	if (key !== versionCache.key) { const h = createHash('sha1'), kept = new Map(); for (const f of files) { const b = readFileSync(f), rel = path.relative(PUBLIC, f).split(path.sep).join('/'); h.update(b); if (versionedPath(['v', 'x', ...rel.split('/')])) kept.set(rel, b); } versionCache = { key, version: h.digest('hex').slice(0, 12), asked: versionCache.asked }; keepVersion(versionCache.version, kept); } // the bytes it hashed, kept per version (lib/page-html.mjs): /v/<version>/… is answered from them
	return versionCache.version;
}
setPageVersion(pageVersion); // lib/http.mjs's event streams announce it in their beat

const VENDOR = { 'marked.js': 'marked/lib/marked.umd.js', 'purify.js': 'dompurify/dist/purify.js', 'webauthn.js': '@simplewebauthn/browser/dist/bundle/index.umd.min.js',
	// voice mode's speech detector (Silero VAD on onnxruntime-web). It asks for its worklet, model and wasm by these names.
	'ort.wasm.min.js': 'onnxruntime-web/dist/ort.wasm.min.js', 'ort-wasm-simd-threaded.mjs': 'onnxruntime-web/dist/ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm': 'onnxruntime-web/dist/ort-wasm-simd-threaded.wasm',
	'highlight.js': '@highlightjs/cdn-assets/highlight.min.js', 'xterm.js': '@xterm/xterm/lib/xterm.js', 'xterm.css': '@xterm/xterm/css/xterm.css', 'xterm-fit.js': '@xterm/addon-fit/lib/addon-fit.js', 'katex.js': 'katex/dist/katex.min.js', 'katex.css': 'katex/dist/katex.min.css',
	'vad.js': '@ricky0123/vad-web/dist/bundle.min.js', 'vad.worklet.bundle.min.js': '@ricky0123/vad-web/dist/vad.worklet.bundle.min.js', 'silero_vad_v5.onnx': '@ricky0123/vad-web/dist/silero_vad_v5.onnx' };

const auth = new Auth({ file: path.join(DATA, 'auth.json') });
const devices = new Devices({ file: path.join(DATA, 'devices.json'), log: (m) => console.log(m) }); // paired devices for the remote listener (lib/devices.mjs)
const RA = remoteAccess({ devices, trusted: REMOTE_TRUSTED_PROXY, allow: REMOTE_ALLOW }), cfa = cfGate({ peer: CLOUDFLARE_PROXY, trusted: REMOTE_TRUSTED_PROXY, ...CF_ACCESS }); // the remote listener's admission (lib/remote-access.mjs); the Cloudflare Tunnel option: Access must have signed what comes from cloudflared (Ben, 2026-12-18; lib/cf-access.mjs)
allowListWarnings({ ALLOW_IPS: ALLOW, DIRECT_ALLOW: DIRECT, REMOTE_ALLOW }).forEach((w) => console.error(w)); if (directAllowWarning()) console.warn(directAllowWarning()); if (ownerNote(OWNER_EMAILS, PROXY_GATE.on)) console.log(ownerNote(OWNER_EMAILS, PROXY_GATE.on)); trustedProxyWarnings({ trusted: REMOTE_TRUSTED_PROXY, direct: DIRECT, inDocker: IN_DOCKER }).then((ws) => ws.forEach((w) => console.warn(w)));
// PUSH_STUB_FILE (tests only): write notifications to a file instead of calling Apple/Google.
const pushStub = process.env.PUSH_STUB_FILE ? async (sub, payload) => fs.appendFile(process.env.PUSH_STUB_FILE, JSON.stringify({ endpoint: sub.endpoint, payload: JSON.parse(payload) }) + '\n') : undefined;
// APNs for the native iPhone app (lib/apns.mjs; Ben, 2026-11-30): the live service with a key in ~/.config/apns sends to Apple;
// a test instance only ever writes to APNS_STUB_FILE (never Apple), and without either the app's tokens are kept but unused
const apnsKey = isLive() ? findKey() : null;
let apns = null;
if (process.env.APNS_STUB_FILE) apns = ((f) => ({ send: async (d, msg) => { await fs.appendFile(f, JSON.stringify({ token: d.token, env: d.env, msg }) + '\n'); return { ok: true, status: 200 }; }, sendBackground: async (d, data) => { await fs.appendFile(f, JSON.stringify({ token: d.token, env: d.env, background: data }) + '\n'); return { ok: true, status: 200 }; } }))(process.env.APNS_STUB_FILE);
else if (apnsKey) try { apns = new Apns(apnsKey); console.log(`[apns] key ${apnsKey.keyId}, topic ${apnsKey.topic}`); } catch (e) { console.error('[apns] key unreadable:', e.message); }
const push = new Push({ file: path.join(DATA, 'push.json'), subject: PUSH_SUBJECT, send: pushStub, apns, up: unifiedPushFor(unifiedpushConfig(), isLive()), stream: new AppStream(), relay: pushRelayFor(pushRelayConfig(), isLive(), path.join(DATA, 'push-relay.json')) }); // the Android app's UnifiedPush (lib/unifiedpush.mjs; null = off)
devices.onRevoke = (id) => push.dropPaired(id); devices.onPair = (d) => notifier.external(['-t', 'New device paired with build', '--click', `${PUSH_ORIGIN}/`, `"${d.name}" was paired${d.lastIp ? ` from ${d.lastIp}` : ''} at ${new Date(d.createdAt).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}. Not you? Remove it in Settings, Phones and other devices.`], { kind: 'ask', why: 'device paired', sw: 'PAIR_NOTIFY', toast: false }); // a removed device's push sign-ups go with it; every new pairing is told (security review, 2026-12-15), always as a push
// The only thing that ever buzzes Sean's phone: a session stuck on a danger-list approval.
// Renewing the box's Claude login from the page (the terminal's /login). Idle sessions are put to
// sleep afterwards, so the next message in each starts a process on the new login (see restIdle).
// profiles added from Settings (Ben, 2026-11-16: "be able to add a new profile"): kept in DATA_DIR/accounts.json next to the
// unit's ACCOUNTS, each with its own Claude Code config folder ~/.claude-<name>
const ACCT_FILE = path.join(DATA, 'accounts.json');
const addedAccounts = () => loadStateSync(ACCT_FILE, () => [], { isOk: Array.isArray }).data; // at boot; Add profile re-reads it itself (routes/accounts.mjs)
for (const a of addedAccounts()) if (a?.name && a?.dir && !ACCOUNTS.some((x) => x.name === a.name)) ACCOUNTS.push({ name: a.name, dir: a.dir });
// the shared prompt (lib/shared-prompt.mjs; Ben, 2026-11-19): every profile's CLAUDE.md imports one file. Only the instance whose
// DATA_DIR is named by SHARED_PROMPT_LINK (the unit sets its own) writes profiles' CLAUDE.md: shells inside build inherit the unit's
// env, so a plain on/off switch would reach every test instance started from a chat, which always has a DATA_DIR of its own.
const SP_LINK = Boolean(process.env.SHARED_PROMPT_LINK) && path.resolve(process.env.SHARED_PROMPT_LINK) === path.resolve(DATA);
// (which DATA_DIR may link profiles is its own setting, not lib/config.mjs's LIVE)
// an instance that does not link may still edit a shared file it was pointed at, never the real default one
const SP_EDIT = SP_LINK || Boolean(process.env.SHARED_PROMPT);
sharedNotesAt(SP_LINK ? SP.SHARED_FILE.replace(HOME + '/', '~/') : null); if (SP_LINK) { const r = SP.ensureImports(ACCOUNTS); for (const [n, v] of Object.entries(r)) if (v !== 'present') console.log(`[shared-prompt] ${n}: ${v}`); }

/* Tools & connectors (lib/tools.mjs; Ben, 2026-11-23): MCP servers, plugins and claude.ai connectors per profile, each switched on or
   off for the whole profile in its settings.json. Only the live instance (SHARED_PROMPT_LINK = its DATA_DIR) writes profiles'
   settings; a test instance needs TOOLS_WRITE=1 AND stand-in ACCOUNTS dirs. */
const TOOLS_EDIT = SP_LINK || process.env.TOOLS_WRITE === '1';
// a test instance (TOOLS_WRITE=1, not the live DATA_DIR) may only write stand-in profiles: never ~/.claude, ~/.claude-*, ~/.claude.json
const realHomeClaude = (a) => { if (!a.dir) return true; let d = a.dir; try { d = realpathSync(a.dir); } catch {} const h = REAL(HOME); return d === h || path.dirname(d) === h && /^\.claude/.test(path.basename(d)); };
const tools = new Tools({ accounts: ACCOUNTS, dataDir: DATA, home: HOME, editable: TOOLS_EDIT, mayWrite: SP_LINK ? null : (a) => !realHomeClaude(a),
	probe: makeProbe({ query: sdkQuery, env: accountEnv, cwd: HOME, spawn: () => chatSpawner('tools') }), envFor: accountEnv, pluginCost, synced: (a) => plugins.synced(a),
	onChange: ({ account }) => chat.feed.send({ t: 'tools', account }) }), plugins = new Plugins({ target: profilePlugins({ tools, run: (args, o) => claudeRun(args, { cwd: HOME, ...o }), env: accountEnv }), onChange: (account) => chat.feed.send({ t: 'tools', account }) }); // lib/plugins.mjs: installing and removing plugins
chat.commands.ask = ({ machine, account }) => (isRemote(machine) ? chat.machineTools?.commands(machine) : askCommands({ query: sdkQuery, env: accountEnv(account), cwd: HOME, spawn: chatSpawner('tools') })); chat.onMcpStatus = mcpStatusTo({ machineTools: () => chat.machineTools, noteLive: (a, l, i) => tools.noteLive(a, l, i) }); // a machine's chat tells about that machine's servers, not this one's; a chat here ('local') about this one's
// one sign-in helper per account (the box used to renew only the default one)
const hostClaude = startHostClaude(); /* host mode: the host's claude vs the SDK's (lib/claude-version.mjs) */ const logins = new Map(); const loginExpiry = startLoginExpiry({ file: path.join(DATA, 'login-expiry.json'), accounts: () => ACCOUNTS.map((a) => a.name), statusOf: (n) => loginFor(n).status(), origin: PUBLIC_ORIGIN, send: async (args, { mark } = {}) => (mark !== 'expired' && inQuiet(notifier.settings.quiet) ? 0 : notifier.external(args, { kind: 'ask', why: 'login expiry push', sw: 'LOGIN_EXPIRY_NOTIFY', toast: false })) }); const updates = startUpdates({ file: path.join(DATA, 'updates.json'), dataDir: DATA, version: BUILD_VERSION, waitHook: true, channel: UPDATE_CHANNEL, busy: () => chat.restartInfo().busy, hostClaude: () => hostClaude?.status() || null, voiceSvc: () => voice.engines(), notify: (title, body, { kind } = {}) => notifier.external(['-t', title, '--click', `${PUBLIC_ORIGIN}/`, body], { kind: kind || 'done', why: 'update', sw: 'UPDATE_NOTIFY', toast: true }) }); /* in-app updates: lib/updates.mjs; only where an updater sidecar exists (UPDATER_TOKEN) */ // push at 7, 3, 1 days and when expired (lib/login-expiry.mjs); returns what the notifier reported (0 = not delivered: LOGIN_EXPIRY_NOTIFY=0, or quiet hours for the early warnings, which wait; only expired goes through them); toast false = always a push
const loginFor = (name) => {
	const a = ACCOUNTS.find((x) => x.name === name); if (!a) throw new HttpError(400, 'unknown account');
	if (!logins.has(a.name)) logins.set(a.name, new ClaudeLogin({ env: accountEnv(a.name), onSignedIn: () => { chat.restIdle(); loginExpiry.check(a.name, { fresh: true }).catch(() => {}); } }));
	return logins.get(a.name);
};
// the task board (lib/board.mjs): cards follow their chats, so every status change pokes it; its own changes go out on the feed
const defaults = new DefaultFolders({ prefs: () => PREFS?.newFolders, home: HOME, projects: PROJECTS, scratch: SCRATCH, accounts: () => ACCOUNTS.map((a) => a.name) }); // a default folder per profile for new chats (lib/default-folder.mjs)
const board = new Board({ chat, dataDir: DATA, root: PROJECTS, projects: () => projects(), defaults, origin: PUBLIC_ORIGIN, onChange: () => chat.feed.send({ t: 'board' }), finder, toConcierge: THOUGHT_CONCIERGE ? (o) => sendThought(chat, { cwd: SCRATCH, ...o }) : null }); voice.board = chat.board = board; // + the router's search stage and its "concierge" outcome (lib/board-route.mjs) // spoken "quick thought" (lib/voice-commands.mjs)
// concierge status notes (lib/concierge-notes.mjs): a chat the concierge dispatched (board card) or tracked (send with track: true) or follows (send, follow_chat) finishes,
// fails or starts asking: one batched "[Status update from build" note starts a concierge turn (CONCIERGE_PUSH=0 turns this off)
const carry = new FileCarry({ ref: (p, v) => chat.fileRef(p, v), view: (id) => chat.view(id).catch(() => null) }), CPUSH = process.env.CONCIERGE_PUSH !== '0', conciergeOn = (id) => CPUSH && Boolean(id) && id === findConcierge(store);
const cnotes = new ConciergeNotes({ concierge: () => findConcierge(store), view: (id, { wake }) => wake ? chat.view(id) : chat.views.get(id), send: (v, text, rows) => chat.message(v, { text, when: 'after', src: 'status', srcChats: (rows || []).map((r) => r.chat || null) }), note: async (rows, me) => updateNote(await carry.rows(rows, me)), talking: (v) => Date.now() - (v.voiceAt || 0), file: path.join(DATA, 'concierge-notes.json') }); cnotes.load();
board.onUpdate = (c) => { if (c.from !== 'concierge' || !CPUSH) return; const r = board.updates(c.updated - 1)?.find((x) => x.card === c.id); if (r) cnotes.add({ ...r, at: r.chat ? store.session(r.chat)?.lastResultAt || 0 : 0 }, 'board'); };
// send with reply: true in the background (lib/bgreply.mjs): build watches the ask and posts the reply into the calling chat
const outbox = outboxFor({ DATA, chat }), recentFiles = new RecentFiles({ file: path.join(DATA, 'recent-files.json') }); const bgReplies = new BgReplies({ file: path.join(DATA, 'bg-replies.json'),
	state: async (target, ask, from) => { const v = await chat.view(target); if (!v) return null; return { ...await carry.state(askState(v, ask, store.session(target) || {}), target, from), title: store.session(target)?.title || null }; },
	// only into an idle caller, so the note starts a turn at once (a queued one would be held as "Not sent" by a restart);
	// `force` (a caller busy for over a day) queues it behind its turn after all
	deliver: async (from, text, { force } = {}) => {
		const v = await chat.view(from); if (!v) throw new Error('the calling chat is gone');
		if (!force && (v.live?.working || v.starting || v.live?.pending?.size || v.switching || v.queued.some((q) => q.reason !== 'held'))) return false;
		await chat.message(v, { text, when: 'after', src: 'chat' }); return true;
	} }).start();
chat.awaitingReply = (id) => bgReplies.awaiting(id);
// following work another chat does (lib/follows.mjs; Ben, 2026-11-20): what a target chat is doing, read without loading it
const followState = (id) => {
	const meta = store.session(id); const v = chat.views.get(id);
	if (!meta && !v) return null;
	const live = v?.live, state = live ? live.state() : 'asleep';
	const bg = (live?.tasks ? [...live.tasks.values()].some((x) => x.background) : false) || Boolean(chat.awaitingReply?.(id));
	let failed = false, failText = '';
	if (v?.events?.length) for (let i = v.events.length - 1; i >= 0; i--) { const e = v.events[i]; if (e.t === 'user') break; if (e.t === 'result') { failed = Boolean(e.isError) && !/Please run \/login/.test(e.text || ''); failText = failed ? String(e.text || e.errors?.join(' · ') || '') : ''; break; } }
	return { state, asks: chat.openAsks(id), busy: state === 'running' || Boolean(v?.queued?.some((q) => q.reason !== 'held')) || bg || Boolean(v?.starting), lastResultAt: meta?.lastResultAt || 0, preview: meta?.preview || '', failed, failText, title: meta?.title || v?.sdkTitle || null, project: projectName(meta?.cwd || v?.cwd || '') || null };
};
const follows = new Follows({ file: path.join(DATA, 'follows.json'), state: followState,
	card: (id) => { const c = board.data?.cards.find((x) => x.id === id); return c ? { session: c.session || null, title: c.title || null } : null; },
	wakeAll: conciergeOn, // the concierge's follows start a turn like its dispatches (over the wake cap they come back as passive notes)
	deliver: async (watcher, items, opts) => { if (opts.urgent && conciergeOn(watcher)) { for (const i of items) cnotes.add(followRow(i, i.kind === 'finished' || i.kind === 'now' ? finalAnswer(chat.views.get(i.chat)?.events) : '', store.session(i.chat)?.lastResultAt || 0), 'follow'); return; }
		const v = await chat.view(watcher); if (!v) throw new Error('the following chat is gone'); await chat.noteFollow(v, items, opts); v.pushStatus(); } });
chat.follows = follows;
// every feed ping also makes the board, background replies and follows look soon (lib/feed.mjs)
const WCFG = widgetConfig(), widget = new WidgetFeed({ list: (limit) => chat.list({ limit, jobs: 1 }), push: WCFG.on ? push : null, n: WCFG.n, gapMs: WCFG.gapMs, settleMs: WCFG.settleMs }); /* the iPhone widgets (lib/widget.mjs) */ chat.feed.onPing(() => board.syncSoon()).onPing(() => bgReplies.soon()).onPing(() => follows.soon()).onPing(() => widget.poke());
{ board.load().then(() => (board.watchDrop(), board.watchSums(), setTimeout(() => board.resume().catch((e) => console.error('[board] resume', e.message)), 5000)), (e) => console.error('[board]', e.message)); }
// wake hooks (lib/wakes.mjs): a chat sets one with wake_me / build-wake and ends its turn; build posts a message into it when it fires.
// start() runs after the chat manager's own restart queue and the board's resume (5 s after boot), so an after-restart wake lands last.
const wakes = chat.wakes = new Wakes({ chat, dataDir: DATA, deployInfo: () => DEPLOYED }); chat.pickerProjects = () => projects(); chat.prWatch = new PrWatch({ chat, ...prWatchConfig() }); setTimeout(() => chat.prWatch.start(), 9000).unref(); // pull requests linked to chats (lib/pr-watch.mjs)
const restartWakes = startRestartWakes({ chat, wakes, dataDir: DATA }); setTimeout(() => restartWakes.ready.then(() => wakes.start()).catch((e) => console.error('[wakes] start', e.message)), 7000).unref(); // the boot read of a hung server's working chats (lib/restart-wakes.mjs) comes before start()
// terminals (lib/term.mjs): tmux sessions on build's own tmux server. The live service owns socket `build`; any other
// instance (a test) gets its own, so it can never see or type into a real shell.
const terms = new Terminals({ socket: process.env.TERM_SOCKET || (PORT === 3009 ? 'build' : `build-${PORT}`), accountDir: (a) => ACCOUNTS.find((x) => x.name === a)?.dir || null });
// virtual desktops (lib/desktop.mjs; Ben, 2026-11-28): Xvnc displays :200+ in build-desktop.slice, outliving restarts. A test instance
// gets its own runtime folder, unit names and display numbers (500 + 4 per port), so it never sees or stops a real one.
const LIVE_DESK = PORT === 3009; const DESK_CFG = desktopConfig();
const desktops = chat.desktops = new Desktops({
	cleanup: !LIVE_DESK, dir: process.env.DESKTOP_DIR || path.join(process.env.XDG_RUNTIME_DIR || os.tmpdir(), LIVE_DESK ? 'build-desktops' : `build-desktops-${PORT}`),
	base: Number(process.env.DESKTOP_BASE) || (LIVE_DESK ? 200 : 500 + (PORT % 100) * 4), count: LIVE_DESK ? Math.max(40, DESK_CFG.max) : DESK_CFG.maxSet ? Math.max(4, DESK_CFG.max) : 4,
	prefix: LIVE_DESK ? 'build-desktop' : `build-desktop-${PORT}`, max: LIVE_DESK || DESK_CFG.maxSet ? DESK_CFG.max : 4, idleMs: DESK_CFG.idleMs, systemd: DESK_CFG.systemd, firefox: DESK_CFG.firefox, appEnv: DESK_CFG.appEnv, minFreeMb: DESK_CFG.minFreeMb, sliceLimits: LIVE_DESK ? { high: DESK_CFG.sliceHigh, max: DESK_CFG.sliceMax } : null, // desktopConfig() (lib/config.mjs); a test instance leaves the slice alone
	onChange: (d) => { for (const s of new Set([d?.session, ...(d?.chats || [])])) if (s) chat.views.get(s)?.pushStatus(); }, // the desk page polls; the owning (or docking) chats' header pills follow
	isWorking: (sid) => Boolean(chat.views.get(sid)?.live?.working), tunnel: new TunnelDesk(tunnelConfig()) // Ben's tunnel machines (t-<name>)
});
await desktops.init().catch((e) => console.error('[desktop] init', e.message)); const rcfg = remoteConfig(undefined, HOME, DATA), remotes = chat.remotes = new Remotes({ ...rcfg, desktops, tunnel: desktops.tunnel, dataDir: DATA, vault: rcfg.logins === 'vault' ? vaultLogins() : null }); // RDP/VNC on desktops (lib/remoteconnect.mjs)
// scheduled jobs (lib/jobs-backend.mjs: cjob or build's own runner, per JOBS_BACKEND); jobsBusy: the page's restart bar lists running jobs (deploy.sh waits for them)
const { jobs, jobTimes } = makeJobs({ chat, notifier: () => notifier, link: (id) => id ? chatLink(PUSH_ORIGIN, id) : `${PUSH_ORIGIN}/#/jobs`, dataDir: DATA, home: HOME, projects: PROJECTS, accounts: ACCOUNTS.map((a) => a.name), accountDirs: Object.fromEntries(ACCOUNTS.map((a) => [a.name, a.dir])), accountSpec: ACCOUNTS.map((a) => `${a.name}:${a.dir || ''}`).join(','), titleOf: (id) => store.session(id)?.title || chat.views.get(id)?.sdkTitle || null }); chat.jobsBusy = () => jobs.busyCached?.() || []; chat.jobs = jobs; // chats' job tools (lib/jobtools.mjs)
/* Native notifications (lib/notify.mjs; Ben, 2026-11-29): every "needs you / finished / failed" from a chat, and the board's,
   voice's and share links' pushes, go through one router: held, re-checked, then a toast on an open page, or Web Push / APNs
   (a toast again when no device took it). A danger-list approval is one of the chat's "needs you" events (lib/chat.mjs). */
const PUSH_ORIGIN = PUBLIC_ORIGIN;
const notifier = new Notifier({ file: path.join(DATA, 'notify.json'), store,
	state: (id) => { const v = chat.views.get(id); return { state: v?.live ? v.live.state() : 'asleep', asks: chat.openAsks(id) }; },
	title: (id) => { const m = store.session(id) || {}, v = chat.views.get(id); return { project: projectName(m.cwd || v?.cwd || '') || null, title: m.title || v?.sdkTitle || null }; },
	webpush: (msg, opts) => push.send(msg, opts),
	feed: chat.feed, appClear: (sid) => push.sendBackground({ clear: { sid } }, { only: 'apns', need: 'clear', collapse: `clear-${sid}` }), // a dismissed chat: apps that say they can (caps) take theirs off the lock screen
	appInUse: () => appInUse(),
	appFailed: () => Boolean(push.lastAppFailed),
	excluded: (id) => id === findConcierge(store),
	askCount: () => { let n = 0; for (const [id, v] of chat.views) if (v.live?.state() === 'requires_action' || chat.openAsks(id) > 0) n++; return n; } });
chat.notice = (sid, kind, info) => { try { /* a side chat (lib/sidechats.mjs): its replies show in its card, not as notices; an approval or card does notify ("Side chat: …"), and its link opens the side chat itself, where the card can be answered */ if (store.session(sid)?.sideOf) { if (kind !== 'ask') return; info = { ...info, text: `Side chat: ${info?.text || ''}` }; } notifier.event(sid, kind, info); } catch (e) { console.error('[notify]', e.message); } }; chat.sides = new SideChats(chat); const releaseNotes = wireReleaseNotes({ dir: path.join(DATA, 'release-notes'), notifier, feed: chat.feed, link: `${PUSH_ORIGIN}/#/whats-new`, updates, setBeatExtra, version: pageVersion, ask: (prompt, o) => askModel(prompt, { env: accountEnv(DEFAULT_ACCOUNT), cwd: HOME, model: 'haiku', ...o }) }); /* What's new: lib/release-notes.mjs */
// spare-login and API-spend alerts (earlier ones, raised during boot, are sent now); toast: false = always a push, even while a page is in use (they never come back as one)
chat.spares.attach((args) => { notifier.external(args, { kind: 'ask', why: 'spares', sw: 'SPARES_NOTIFY', toast: false }).catch((e) => console.error('[notify] spares', e.message)); }); onStateNotice((n) => { notifier.external(['-t', 'build: a saved file could not be read', '--click', `${PUBLIC_ORIGIN}/`, n.text], { kind: 'ask', why: 'state file', sw: 'STATE_NOTIFY' }).catch((e) => console.error('[notify] state', e.message)); }); // a state file set aside or left unsaved at start (lib/store.mjs loadState): told once the router exists
board.send = (args) => { notifier.external(args, { kind: /^Needs you/.test(args[args.length - 1] || '') || /needing you/.test(args[1] || '') ? 'ask' : 'done', why: 'board push', sw: 'BOARD_NOTIFY' }).catch((e) => console.error('[notify] board', e.message)); };
// kind 'ask': an answer he asked for out loud gets through quiet hours and the cap
setVoicePush((args) => notifier.external(args, { kind: 'ask', why: 'voice answer push', sw: 'VOICE_NOTIFY', toast: false }));

// Face ID lock. Processes on this box skip it (they already have a shell as sean) unless a
// test asks for it; everything arriving through Caddy needs the session cookie once a passkey exists.
const LOCK_LOCAL = process.env.LOCK_LOCAL === '1';
const unlockedBy = (req, who) => (who.remote ? (who.device ? 'device' : null) : !auth.locked || (who.local && !LOCK_LOCAL) ? 'open' : auth.verifyCookie(req.headers.cookie)?.kid || null); // the remote listener: a paired device (lib/remote-access.mjs)
const OPEN_WHILE_LOCKED = /^\/($|healthz$|app\.js$|js\/[\w.-]+\.js$|app\.css$|sw\.js$|manifest\.webmanifest$|(?:fav)?icon[\w.-]*$|vendor\/|voice\/|api\/auth\/|api\/app\/info$)/;

/* ---------- who is calling ---------- */
// Caddy sets X-Forwarded-For to the tailnet address of the device (it discards any
// value the client sent, since no trusted_proxies are configured). No header means
// the caller is a process on this box, which already has a shell as sean.
function caller(req) {
	const peer = req.socket.remoteAddress || '', userOf = takeUser(req); // who signed in: dropped from the request on every path, believed only with the gate pass (lib/gate.mjs, audit #40)
	const viaProxy = TRUSTED_PROXY.includes(peer.replace(/^::ffff:/, ''));
	if (!isLoopback(peer) && !viaProxy) { const bare = peer.replace(/^::ffff:/, ''); return DIRECT.length && allowed(bare, DIRECT) && req.headers['x-forwarded-for'] === undefined ? { ip: bare, ok: true, local: false, direct: true } : { ip: peer, ok: false, local: false }; } // straight from the LAN: never (unless DIRECT_ALLOW names it)
	if (req.headers['x-forwarded-for'] === undefined) return viaProxy ? { ip: '(no xff)', ok: false, local: false } : { ip: 'local', ok: true, local: true };
	const fwd = String(req.headers['x-forwarded-for']).split(',').map((s) => s.trim()).filter(Boolean).pop();
	if (!fwd) return { ip: '(blank)', ok: false, local: false }; // something forwarded it, but would not say for whom
	const pass = PROXY_GATE(req); return signedIn({ ip: fwd, ok: pass || allowed(fwd), local: false }, userOf(pass), OWNER_EMAILS); // off ALLOW_IPS only with the Pi's sign-in pass (checked first so its header is always dropped); OWNER_EMAILS set = another signed-in email is refused
}

// IP allowlisting alone would let any web page open on Sean's phone fire requests at
// this origin from his allowed address. Browsers attach Origin to every state-changing
// request and to WebSocket handshakes, so anything cross-site is refused here.
function originOk(req, who) {
	const origin = req.headers.origin;
	if (!origin) return who.local || req.method === 'GET' || req.method === 'HEAD';
	return ORIGINS.has(origin);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/* The picker's folders. projects() is synchronous but never touches the NAS: Home and Scratch are fixed, the workspace folders come
   from a cached list refreshed in the background (boot, then when older than PROJ_TTL) with async readdir raced against a timeout,
   keeping the last good list. A refresh in flight is never started twice, since a stalled NFS call holds a libuv thread whether
   or not we wait for it. (architecture review, 2026-11-25: projects() used to readdirSync + statSync each entry per call.) */
const PROJ_TTL = 30_000, PROJ_WAIT = 3000;
const PROJ = { dirs: [], at: 0, loaded: false, flight: null };
const projName = (n) => !n.startsWith('.') && !n.startsWith('_');
function refreshProjects() {
	const wait = () => Promise.race([PROJ.flight, new Promise((r) => { const t = setTimeout(r, PROJ_WAIT); t.unref?.(); })]);
	if (PROJ.flight) return wait();
	const scan = (async () => {
		const ents = await fs.readdir(PROJECTS, { withFileTypes: true });
		const dirs = [];
		await Promise.all(ents.map(async (e) => {
			if (!projName(e.name)) return;
			let dir = e.isDirectory();
			if (!dir && e.isSymbolicLink()) { try { dir = (await fs.stat(path.join(PROJECTS, e.name))).isDirectory(); } catch {} } // symlink loops / dead links on the NAS
			if (dir) dirs.push(e.name);
		}));
		return dirs.sort();
	})();
	const done = scan.then((dirs) => { PROJ.dirs = dirs; PROJ.at = Date.now(); PROJ.loaded = true; }, (e) => { PROJ.at = Date.now(); if (PROJ.loaded) console.error('[projects] refresh failed, keeping the last list:', e.message); else { PROJ.loaded = true; console.error('[projects] first scan failed:', e.message); } });
	PROJ.flight = done.finally(() => { PROJ.flight = null; });
	return wait();
}
const nestedProjects = new NestedProjects({ root: PROJECTS, tops: () => PROJ.dirs }); refreshProjects().then(() => nestedProjects.refresh()); // + the Move sheet's nested suggestions (lib/nested-projects.mjs)
function projects() {
	if (Date.now() - PROJ.at > PROJ_TTL) refreshProjects();
	const out = [{ name: 'Home', path: HOME, hint: '~' }];
	for (const name of PROJ.dirs) { const p = path.join(PROJECTS, name); out.push({ name, path: p, hint: path.relative(HOME, p).startsWith('..') ? p : `~/${path.relative(HOME, p)}` }); }
	out.push({ name: 'Scratch', path: SCRATCH, hint: 'throwaway folder for trying things' });
	return out;
}
// Throwaway test instances list Sean's real sessions in their Archive (the session store
// is global). RESTRICT_CWD makes sure a test can read those but never wake or write one (which FOLDERS may run: its own setting;
// whether this is the live service at all is lib/config.mjs).
const RESTRICT = process.env.RESTRICT_CWD ? path.resolve(process.env.RESTRICT_CWD) : null;
chat.mayRun = (cwd) => !RESTRICT || path.resolve(cwd) === RESTRICT || path.resolve(cwd).startsWith(RESTRICT + path.sep);

async function voiceView(id) {
	const v = UUID.test(id || '') ? await chat.view(id) : null;
	const meta = v && store.session(v.id);
	if (!v || !meta?.convo) throw new HttpError(404, 'no such conversation (conversation mode is off in that chat)');
	return v;
}

/* ---------- the read-only file viewer (Ben, 2026-11-16): GET /api/file?path=&session=&raw=0|1 ---------- */
// Rules live in lib/files.mjs. Resolve (~, session folder, :LINE), refuse anything outside $HOME, the workspace and /tmp (FILE_TMP, '' = not)
// or on the deny list, judged on the path as written and again after symlinks are followed.
const REAL = (p) => { try { return realpathSync(p); } catch { return path.resolve(p); } };
const FILE_HOME = REAL(HOME);
const FILE_TMP = process.env.FILE_TMP ?? '/tmp';
const FILE_ROOTS = FV.roots({ home: FILE_HOME, projects: REAL(PROJECTS), tmp: FILE_TMP ? REAL(FILE_TMP) : '' });
const FILE_RULES = { home: FILE_HOME, roots: FILE_ROOTS };
// the secret deny list is OFF (Ben, 2026-11-16: "can we disable secret filtering?"); FILE_HIDE=1 in the unit turns it back on
const HIDDEN = process.env.FILE_HIDE === "1" ? FV.hidden : () => null;

/* "VS Code" in the file viewer: which window gets the file, and starting the tunnel first (lib/vscode.mjs). */
import { execFile } from 'node:child_process';
import net from 'node:net';
import { Duplex, Writable } from 'node:stream';
import { Vscode } from './lib/vscode.mjs'; import { setDeployedCommit, setFoundTunnel, VSCODE_TUNNEL } from './lib/site.mjs'; import { MachineCode, watchLocalName } from './lib/machine-code.mjs';
import { cleanPinnedProjects, PIN_PROJECTS_MAX, PIN_PROJECT_NAME_MAX } from './lib/pinned-projects.mjs'; import { prefsCompact } from './lib/compaction.mjs'; import { DefaultFolders } from './lib/default-folder.mjs'; import { NestedProjects } from './lib/nested-projects.mjs'; import { cardDraftPut } from './lib/card-drafts.mjs'; import { lockDataDir, busyMessage } from './lib/data-lock.mjs';
const RUN_DIR = process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid()}`;
const vscode = new Vscode({ runDir: process.env.VSCODE_RUN_DIR || RUN_DIR, home: FILE_HOME, cli: process.env.VSCODE_CLI || null, tunnelUnit: process.env.VSCODE_TUNNEL_UNIT || 'code-tunnel.service', tunnelCli: process.env.VSCODE_TUNNEL_CLI || undefined, systemctl: process.env.VSCODE_SYSTEMCTL || 'systemctl' }); if (!VSCODE_TUNNEL) watchLocalName(setFoundTunnel); // no tunnel name set: the one this server runs, found by itself (issue #49)
/* build restarting itself: the restart has to run OUTSIDE build's cgroup (stopping build stops everything in it), so it is a transient
   systemd timer + service two seconds out, like deploy.sh --delayed. Only when this process IS build.service's main process: a test
   instance started from a chat inherits the unit's environment and cgroup, and must never restart the live service. RESTART_NOW_CMD
   (a JSON argv) replaces the command on a test instance. */
const sh = (cmd, args) => new Promise((resolve) => execFile(cmd, args, { timeout: 15_000 }, (err, so, se) => resolve({ err, out: String(so || ''), why: String(se || err?.message || '').trim().slice(0, 300) })));
async function restartSelf() {
	let argv = null;
	if (process.env.RESTART_NOW_CMD) { try { argv = JSON.parse(process.env.RESTART_NOW_CMD); } catch {} if (!Array.isArray(argv) || !argv.length || !argv.every((a) => typeof a === 'string')) throw Object.assign(new Error('RESTART_NOW_CMD is not a JSON list of strings.'), { status: 500 }); }
	else {
		const m = await sh('systemctl', ['--user', 'show', '-p', 'MainPID', '--value', 'build']);
		if (Number(m.out.trim()) !== process.pid) throw Object.assign(new Error('This server is not the build service, so it does not restart it. Restart it by hand.'), { status: 501 });
		argv = ['systemd-run', '--user', '--collect', '--quiet', `--unit=build-restart-${Date.now()}`, '--on-active=2', '/usr/bin/systemctl', '--user', 'restart', 'build'];
	}
	console.log('[restart now]', argv.join(' '));
	const r = await sh(argv[0], argv.slice(1));
	if (r.err) throw Object.assign(new Error(`Could not schedule the restart: ${r.why}`), { status: 500 });
}
/* Shared between browsers (Ben, 2026-11-16: "chat drafts should be shared across browsers as well as the highlight color"):
   DATA/prefs.json = { accent: { v, at }, drafts: { <session id>: { text, at } }, cards (partly answered question cards, lib/card-drafts.mjs), working, newModel, newModels: { <account>: model } }. Newest write wins (`at`, server clock). An
   emptied draft stays as a tombstone for a week so an older copy in another browser cannot bring it back. Each change goes
   to every open page through /api/feed as { t: 'prefs', … , tab } (the sender ignores its own). */
const PREFS_FILE = path.join(DATA, 'prefs.json');
let PREFS = null, prefsWrite = Promise.resolve(), prefsReadOnly = false; // prefsReadOnly: prefs.json could not be read at start, so it is never saved over (lib/store.mjs loadState)
// Lazy history: how many events a page gets first, and where a stretch may start: at least `n` events before `end`, widened back to the
// start of a turn (his message, not one sent mid-turn), so a turn's steps and results are never split across stretches.
const HISTORY_TAIL = Number(process.env.HISTORY_TAIL || 150);
function historyCut(events, end, n) {
	let i = Math.max(0, end - n);
	while (i > 0 && !(events[i].t === 'user' && !events[i].midTurn)) i--;
	return i;
}
async function prefsLoad() {
	if (!PREFS) { const r = await loadState(PREFS_FILE, () => ({})); PREFS ||= r.data; prefsReadOnly ||= !r.writable; PREFS.drafts ||= {}; PREFS.accent ||= null; if (typeof PREFS.working === 'number') setMaxWorking(PREFS.working); chat.setRestartHold(PREFS.restartHold !== false); chat.newModel = PREFS.newModel || null; if (!PREFS.newModels || typeof PREFS.newModels !== 'object' || Array.isArray(PREFS.newModels)) PREFS.newModels = {}; chat.newModels = PREFS.newModels; chat.compactPrefs = PREFS.compact || null; }
	chat.newMode = newModeOf(PREFS); PREFS.working = Number.isFinite(maxWorking()) ? maxWorking() : 0; desktops.setShowTunnel(PREFS.showTunnel !== false); // 0 = no limit
	return PREFS;
}
async function prefsPut(b) {
	const P = await prefsLoad(), at = Date.now(), ev = { t: 'prefs', tab: typeof b.tab === 'string' ? b.tab.slice(0, 40) : '' };
	if (typeof b.accent === 'string') { if (b.accent && !/^#[0-9a-f]{6}$/i.test(b.accent)) throw new HttpError(400, 'accent must be #rrggbb or empty'); P.accent = ev.accent = { v: b.accent.toLowerCase(), at }; }
	if (b.draft && UUID.test(String(b.draft.id || '')) && typeof b.draft.text === 'string') {
		const text = b.draft.text.slice(0, 50_000);
		P.drafts[b.draft.id] = { text, at }; ev.draft = { id: b.draft.id, text, at };
		const ids = Object.keys(P.drafts);
		for (const id of ids) if (!P.drafts[id].text && at - P.drafts[id].at > 7 * 86400_000) delete P.drafts[id];
		if (ids.length > 300) for (const id of ids.sort((x, y) => P.drafts[x].at - P.drafts[y].at).slice(0, ids.length - 300)) delete P.drafts[id];
	}
	// chats working at once (0 = no limit): applied at once, and messages parked for a slot go out
	if (b.working != null) { const n = Number(b.working); if (!Number.isInteger(n) || n < 0 || n > 99) throw new HttpError(400, 'working is 0 (no limit) to 99'); setMaxWorking(n); P.working = ev.working = n; setTimeout(() => chat.releaseSlots(), 0); }
	// messages while an update waits to restart (Ben, 2026-11-18): true = held until the restart (the default), false = sent at once
	if (b.restartHold != null) { if (typeof b.restartHold !== 'boolean') throw new HttpError(400, 'restartHold is true or false'); chat.setRestartHold(b.restartHold); P.restartHold = ev.restartHold = b.restartHold; }
	// following work a chat starts (lib/follows.mjs; Ben, 2026-11-20: "keep the default off unless Ben chooses it"): the default when a chat does not say
	if (b.followDefault != null) { if (typeof b.followDefault !== 'boolean') throw new HttpError(400, 'followDefault is true or false'); P.followDefault = ev.followDefault = b.followDefault; }
	// sidebar Scratch chats (2026-11-18, task board: "hide scratch unless pinned"): true = hidden unless pinned; job runs (Ben, 2026-11-29: their own
	// section, hidden by default): true = the Scheduled runs section shows; tunnel machines as Desktop tabs (Ben, 2026-12-01; lib/tunnel-desk.mjs): false = hidden, not polled
	for (const k of ['hideScratch', 'showJobs', 'showTunnel', 'meetingInsights']) if (b[k] != null) { if (typeof b[k] !== 'boolean') throw new HttpError(400, `${k} is true or false`); P[k] = ev[k] = b[k]; if (k === 'showTunnel') desktops.setShowTunnel(b[k]); }
	// pinned projects (Ben, 2026-12-02; lib/pinned-projects.mjs): the sidebar's collapsible groups, in order
	if (b.pinnedProjects != null) { const list = cleanPinnedProjects(b.pinnedProjects); if (!list) throw new HttpError(400, `pinnedProjects is a list of up to ${PIN_PROJECTS_MAX} project names (1 to ${PIN_PROJECT_NAME_MAX} characters each)`); P.pinnedProjects = ev.pinnedProjects = list; }
	if (b.minutesModel != null) { if (typeof b.minutesModel !== 'string' || !Object.hasOwn(MINUTES_MODELS, b.minutesModel)) throw new HttpError(400, 'minutesModel is haiku, sonnet or opus'); P.minutesModel = ev.minutesModel = b.minutesModel; } // minutes keeper's model (Ben, 2026-12-01), read at each pass: live
	if (b.keepAudio != null) { if (typeof b.keepAudio !== 'boolean') throw new HttpError(400, 'keepAudio is true or false'); P.keepAudio = ev.keepAudio = b.keepAudio; meeting.pushAudio(); } if (b.keepVoiceAudio != null) { if (typeof b.keepVoiceAudio !== 'boolean') throw new HttpError(400, 'keepVoiceAudio is true or false'); P.keepVoiceAudio = ev.keepVoiceAudio = b.keepVoiceAudio; } // keep meeting audio (Ben, 2026-12-01) // keepVoiceAudio: conversation audio (Ben, 2026-12-08: "make audio retention switchable"), lib/voice-audio.mjs
	// the model new chats start on (Ben, 2026-11-17): a picker value ("opus", "sonnet[1m]", a full id), '' = Claude Code's default
	if (typeof b.newModel === 'string') { const m = b.newModel === 'default' ? '' : b.newModel; if (m && !/^[A-Za-z0-9._:\[\]-]{1,100}$/.test(m)) throw new HttpError(400, 'newModel is a model name or empty');
		// per profile (Ben, 2026-11-17: "should have default model by profile"): with `account` the pick is that profile's own ('' = Claude Code's
		// default, kept as an explicit choice); without it, the older one-for-all value, which profiles with no pick of their own still follow
		if (b.account != null) { if (!ACCOUNTS.some((a) => a.name === b.account)) throw new HttpError(400, 'unknown account'); P.newModels[b.account] = m; ev.newModels = P.newModels; }
		else { P.newModel = ev.newModel = m; chat.newModel = m || null; } }
	cardDraftPut(P, b, ev, at); powerRatePut(P, b, ev); if (prefsCompact(P, b, ev)) chat.compactPrefs = P.compact; if (b.newFolder != null) await defaults.put(P, b, ev); putNewMachine(P, b, ev, { accounts: ACCOUNTS, machineIds: () => chat.machineProjects?.ids() || [] }); putNewMode(P, b, ev, chat); // the folder new chats with no project start in, per profile (Ben, 2026-12-03; lib/default-folder.mjs): '' = Home; prefsCompact: the one auto-compact default (lib/compaction.mjs)
	// a colour per profile (Ben, 2026-11-17: "allow for selecting color by profile"): its tag on chats and its filter chip; '' = the accent
	if (b.acctColor && typeof b.acctColor === 'object') { const { account, color } = b.acctColor;
		if (!ACCOUNTS.some((a) => a.name === account)) throw new HttpError(400, 'unknown account');
		if (typeof color !== 'string' || (color && !/^#[0-9a-f]{6}$/i.test(color))) throw new HttpError(400, 'color must be #rrggbb or empty');
		P.acctColors ||= {}; if (color) P.acctColors[account] = color.toLowerCase(); else delete P.acctColors[account]; ev.acctColors = P.acctColors; }
	if (!ev.accent && !ev.draft && ev.working == null && ev.newModel == null && !ev.newModels && !ev.acctColors && ev.restartHold == null && ev.hideScratch == null && ev.showJobs == null && ev.showTunnel == null && !ev.pinnedProjects && ev.followDefault == null && ev.powerRate == null && ev.minutesModel == null && ev.keepAudio == null && ev.keepVoiceAudio == null && ev.meetingInsights == null && !ev.newFolders && !ev.newMachines && ev.newMode == null && !ev.card && !ev.compact) throw new HttpError(400, 'nothing to save');
	if (!prefsReadOnly) prefsWrite = prefsWrite.then(async () => { const tmp = PREFS_FILE + '.tmp'; await fs.writeFile(tmp, JSON.stringify(P), { mode: 0o600 }); await fs.rename(tmp, PREFS_FILE); }).catch((e) => console.error('prefs write failed:', e.message));
	chat.feed.send(ev);
	return { ok: true, at: ev.card?.at || at };
}

prefsLoad().catch(() => {}); // applies a saved limit on chats working at once before the first message

// chats with a claude process up, per account: they keep the tools they started with (Tools & connectors says so)
const runningBy = () => { const n = {}; for (const v of chat.views.values()) if (v.live && !v.live.ended) { const k = v.machine && v.machine !== 'local' ? `machine:${v.machine}` : v.account; n[k] = (n[k] || 0) + 1; } return n; };

/* ---------- routes ---------- */
const ROUTES = new Routes([
	...memoryRoutes({ ACCOUNTS, HOME, PROJECTS, DATA, live: SP_LINK, projects, projectName, chat, store, SP, SP_EDIT, projectsFile: board.projectsFile, remotes: () => chat.paired, machineProjects: () => chat.machineProjects }), // the memory explorer (#/projects): only the live instance writes real profiles
	...jobsRoutes({ jobs, jobTimes, JOB_NAME, chat, notifier, accounts: ACCOUNTS.map((a) => a.name) }), ...releaseNotesRoutes({ notes: releaseNotes }), ...recapRoutes({ DATA, board, store, chat, jobs, notifier, link: (week) => `${PUSH_ORIGIN}/?recap=${week}#/projects` }), // weekly recap: lib/recap.mjs
	...authRoutes({ auth, unlockedBy, ORIGINS, originOk: (req, who) => (who.remote ? who.https && RA.wsOk(req, who) : ORIGINS.has(req.headers.origin)), mayManage: (req, who) => !who.remote || Boolean(auth.verifyCookie(req.headers.cookie)) }), // remote: https only; passkeys added or removed only after Face ID there (never the first: it would lock the PC's own browser out)
	...pushRoutes({ push, notifier, chat }), ...widgetRoutes({ widget }),
	...fontRoutes({ DATA }),
	...hostRoutes({ hostStats, prefsLoad, wallPower: startWallPower(DATA) }),
	...vscodeRoutes({ vscode, FILE_ROOTS, FILE_RULES, HIDDEN }),
	...voicesRoutes({ voices, meeting }),
	...toolsRoutes({ tools, runningBy, plugins, commands: chat.commands, machines: () => chat.machineTools, restart: (match) => chat.restartRunning(match) }),
	...promptsRoutes({ chat }),
	...sharedPromptRoutes({ SP, SP_LINK, SP_EDIT, ACCOUNTS }),
	...accountsRoutes({ chat, ACCOUNTS, DEFAULT_ACCOUNT, FILE_HOME, SP, SP_LINK, ACCT_FILE, loginFor, loginExpiry }),
	...micsRoutes({ mics, store, UUID }),
	...modelsRoutes({ chat }),
	...meRoutes({ auth }),
	...usageRoutes({ chat, DEFAULT_ACCOUNT }),
	...projectsRoutes({ projects, root: PROJECTS, home: HOME, defaults, nested: nestedProjects, paired: () => chat.machineProjects && { machines: chat.machineProjects.machines(), projects: chat.machineProjects.list(), newMachines: Object.fromEntries(ACCOUNTS.map((a) => [a.name, null])), newMachineFor: chat.newMachineFor } }),
	...pinsRoutes({ chat }), ...sectionsRoutes({ sections, chat, store, UUID }), ...machinesRoutes({ machines: () => mesh.machines, remotes: () => chat.paired, projects: () => chat.machineProjects, code: () => (chat.machineCode ||= new MachineCode({ dir: path.join(DATA, 'machines'), remotes: () => chat.paired || null })), updater: () => chat.agentUpdater }), // code: `local` (this server's VS Code) works without paired machines too
	...restartRoutes({ chat, restartSelf }), ...updatesRoutes({ updates }),
	...shareRoutes({ setShareEnabled: (on) => shares.setEnabled(on), shareInfo, chat }), ...shareItemRoutes({ items: () => SHI, chat, HOME, DATA, FILE_ROOTS, FILE_RULES, base: () => SHARE_BASE, isOn: () => shares.enabled }), ...shareUploadRoutes({ chat, board, defaults, DATA, HOME, PROJECTS, SCRATCH, ACCOUNTS, DEFAULT_ACCOUNT, UUID }), // phone share: lib/share-upload.mjs
	...outboxRoutes({ DATA, chat, UUID, outbox }), ...searchRoutes({ searchSessions, search, records, chat, searchRow, HIDDEN, FILE_RULES, FILE_ROOTS, DATA, recentFiles, semantic, find: finder, ACCOUNTS, DEFAULT_ACCOUNT, accountEnv, HOME }), // + ⌃G's files and meaning search (routes/search.mjs, lib/semantic.mjs)
	...previewsRoutes({ chat, UUID }),
	...conciergeRoutes({ chat, store, board, ACCOUNTS, SCRATCH }),
	...followsRoutes({ chat, store, follows, UUID, prefsLoad }),
	...filesRoutes({ chat, DATA, HOME, PROJECTS, DEFAULT_ACCOUNT, UUID, REAL, FILE_ROOTS, FILE_RULES, HIDDEN }),
	...appRoutes({ auth, self: (req, who) => RA.self(req, who), feeds: appFeedDirs(DATA) }), ...devicesRoutes({ devices, remotePort: () => (remoteServer?.listening ? REMOTE_PORT : 0), urls: () => pairUrls({ urls: REMOTE_URLS, port: REMOTE_PORT, host: HOST, inDocker: IN_DOCKER }), reach: pairReach({ urls: REMOTE_URLS, port: REMOTE_PORT, inDocker: IN_DOCKER, publishedPort: REMOTE_PUBLISHED_PORT, tls: REMOTE_TRUSTED_PROXY.length > 0 }) , blocker: pairBlocker({ inDocker: IN_DOCKER, bind: REMOTE_BIND, host: HOST, profiles: COMPOSE_PROFILES }), ca: localCa({ origin: LOCAL_CA_ORIGIN || (REMOTE_TRUSTED_PROXY[0] ? `https://${REMOTE_TRUSTED_PROXY[0]}` : ''), host: LAN_HOST }) }),
	...sessionsRoutes({ chat, store, sections, auth, wakes, watcher, records, bgReplies, carry, UUID, defaults, moveRoots: { home: HOME, projects: PROJECTS, scratch: SCRATCH, refresh: () => (PROJ.flight ? refreshProjects().then(refreshProjects) : refreshProjects()) }, pageVersion, HISTORY_TAIL, historyCut, LOCK_LOCAL,
		// defined further down the file (the table is built first): looked up when a request needs them
		suggestions: { get: (...a) => suggestions.get(...a), pending: (...a) => suggestions.pending(...a), settle: (...a) => suggestions.settle(...a), claim: (...a) => suggestions.claim(...a), release: (...a) => suggestions.release(...a) },
		suggestionList: (id) => suggestionList(id), suggestPing: (v) => suggestPing(v),
		shares: { setSuggest: (...a) => shares.setSuggest(...a), unshare: (...a) => shares.unshare(...a), share: (...a) => shares.share(...a), of: (id) => shares.of(id), setDesk: (...a) => shares.setDesk(...a), setPaused: (...a) => shares.setPaused(...a), okDesk: (...a) => shares.okDesk(...a) }, shareOf: (id) => shareOf(id), ctlWhen: (b) => ctlWhen(b) }),
	...termRoutes({ terms, chat, ACCOUNTS, UUID, RESTRICT, HOME, TERM_NAME, tunnel: desktops.tunnel, desktops, remotes: () => chat.paired }),
	...desktopRoutes({ desktops, chat, UUID, ID_RE: DESK_ID, dataDir: DATA }), ...remoteRoutes({ remotes, chat, UUID }), ...vaultPageRoutes({ chat, store, auth }),
	...vizRoutes({ chat, hostStats, vizLedger, vizHist, ACCOUNTS, DEFAULT_ACCOUNT, accountEnv }),
	...boardRoutes({ board, store, UUID, carry }),
	...prefsRoutes({ prefsLoad, prefsPut }),
	...feedRoutes({ chat, pageVersion }),
	...meetingRoutes({ chat, store, meeting, watcher, mics, UUID, records, keeper, hosts }),
	...meetingsRoutes({ records, glossary, meeting, hosts, store, insights }),
	...voiceRoutes({ voice, voiceView, mics, chat, UUID, ORIGINS }),
]);
// a send from another chat (control socket, tools/build-mcp.mjs sendWhen): now by default, after with queue: true, a cut only when asked for in full
const ctlWhen = (b) => (b.queue === true ? 'after' : b.when === 'interrupt' && b.cut === true ? 'interrupt' : 'now');
async function route(req, res, who, url = new URL(req.url, 'http://x')) {
	const p = url.pathname;
	let seg; try { seg = p.split('/').filter(Boolean).map(decodeURIComponent); } catch { throw new HttpError(400, 'bad URL'); }
	const M = req.method;

	// the route table first (routes/*.mjs, lib/http.mjs `Routes`); what has not moved yet is still the chain below
	const hit = ROUTES.find(M, seg);
	if (hit) return ROUTES.run(hit, { req, res, who, url, p, M, seg });

	if (p === '/healthz') return json(res, 200, { ok: true, working: chat.working(), busy: who.local ? [...chat.busy(), ...((await Promise.resolve(jobs.busy?.()).catch(() => null)) || [])] : chat.busy().length, restartPending: chat.restartHeld(), awake: [...chat.views.values()].filter((v) => v.live).length, version: pageVersion(), ...DEPLOYED });

	if (seg[0] === 'api') {
		throw new HttpError(404, 'no such endpoint');
	}

	if (M !== 'GET' && M !== 'HEAD') throw new HttpError(405, 'method not allowed');
	if (seg[0] === 'vendor' && seg[1] === '3d') return serve3d(req, res, seg.slice(2)); if (seg[0] === 'vendor' && Object.hasOwn(VENDOR, seg[1] || '')) return file(res, path.join(HERE, 'node_modules', VENDOR[seg[1]]), { 'cache-control': 'public, max-age=86400' });
	// the terminal's prompt icons (powerlevel10k etc.): the box's own Nerd Font symbols (pacman ttf-nerd-fonts-symbols), not copied into the repo
	if (p === '/terminal/symbols.ttf') return file(res, process.env.TERM_SYMBOLS_FONT || '/usr/share/fonts/TTF/SymbolsNerdFont-Regular.ttf', { 'cache-control': 'public, max-age=604800' });
	if (seg[0] === 'vendor' && seg[1] === 'fonts' && /^KaTeX_[\w-]+\.(woff2|woff|ttf)$/.test(seg[2] || '') && seg.length === 3) return file(res, path.join(HERE, 'node_modules/katex/dist/fonts', seg[2]), { 'cache-control': 'public, max-age=604800' }); // katex.css asks for fonts/…
	// an upload can be any file type now: only pictures and PDFs are shown by the browser; everything else downloads as plain
	// bytes inside a sandbox, so an uploaded .html, .svg or .js can never run as a page or script on build's own origin
	if (seg[0] === 'uploads' && seg.length <= 3 && seg.slice(1).every((s) => /^[\w.-]+$/.test(s) && !s.includes('..')) && !/\.(png|jpe?g|gif|webp|pdf)$/i.test(seg.at(-1))) return file(res, path.join(DATA, ...seg), { 'cache-control': 'private, max-age=31536000, immutable', 'content-type': 'application/octet-stream', 'content-disposition': 'attachment', 'content-security-policy': "sandbox; default-src 'none'" });
	if ((seg[0] === 'uploads' || seg[0] === 'cache') && seg.length <= 3 && seg.slice(1).every((s) => /^[\w.-]+$/.test(s) && !s.includes('..'))) return file(res, (await attachedPic(DATA, seg, url.searchParams)) || path.join(DATA, ...seg), { 'cache-control': 'private, max-age=31536000, immutable' }); // a picture asked for with a box (?w=&fit=cover: the tiles under a message) comes shrunk

	// the chat used to live at /chat/ next to a terminal prototype; old bookmarks land on the app
	if (seg[0] === 'chat' || seg[0] === 'term') { res.writeHead(302, { location: '/' }); return res.end(); }
	if (!seg.length) { const pg = pageHtml(await fs.readFile(path.join(PUBLIC, 'index.html'), 'utf8'), pageVersion(), CSP); res.writeHead(200, { 'content-type': MIME.html, 'cache-control': 'no-store', ...SECURE, 'content-security-policy': pg.csp }); return res.end(pg.html); }
	const vp = !p.endsWith('/') && versionedPath(seg); if (vp) { const kept = keptFile(seg[1], vp.join('/')) || (Date.now() - versionCache.asked > 1000 && pageVersion() === seg[1] ? keptFile(seg[1], vp.join('/')) : null); if (kept) return sendKept(res, kept, vp.join('/')); res.writeHead(404, { 'content-type': 'text/plain', ...SECURE, 'cache-control': 'no-store' }); return res.end('not found'); } // /v/<version>/app.js and /v/<version>/js/*.js (lib/page-html.mjs): a kept version's bytes from memory, cached for good; a version or file not kept is a 404, never today's file, so no URL is cached with another version's bytes and an open page never runs a mix (its import fails; the page reloads on the beat)
	let rel = seg.join('/'); if (p.endsWith('/')) rel = path.join(rel, 'index.html');
	const abs = path.join(PUBLIC, rel);
	if (!abs.startsWith(PUBLIC + path.sep)) throw new HttpError(404, 'not found');
	if ((await fs.stat(abs).catch(() => null))?.isDirectory()) { res.writeHead(302, { location: p + '/' }); return res.end(); }
	// the voice page may be framed by build itself: conversation mode embeds it in the chat; the terminal and the agent
	// visualizer too (#/term, #/viz and the chat background)
	// the desktop page (noVNC) opens a WebSocket back to this host: named outright, since Safari's 'self' has not always covered wss:
	const wsHost = /^[\w.-]+(:\d+)?$/.test(req.headers.host || '') ? req.headers.host : null;
	if (seg[0] === 'desktop') return file(res, abs, { 'content-security-policy': CSP.replace("frame-ancestors 'none'", "frame-ancestors 'self'").replace("connect-src 'self'", `connect-src 'self'${wsHost ? ` wss://${wsHost} ws://${wsHost}` : ''}`), 'x-frame-options': 'SAMEORIGIN', ...(seg[1] === 'novnc' ? { 'cache-control': 'public, max-age=86400' } : {}) });
	return file(res, abs, seg[0] === 'fonts' ? { 'cache-control': 'public, max-age=604800' } : seg[0] === 'terminal' || seg[0] === 'viz' ? { 'content-security-policy': CSP.replace("frame-ancestors 'none'", "frame-ancestors 'self'"), 'x-frame-options': 'SAMEORIGIN' } : seg[0] === 'voice' || seg[0] === 'meeting' ? { 'content-security-policy': CSP_VOICE.replace("frame-ancestors 'none'", "frame-ancestors 'self'"), 'x-frame-options': 'SAMEORIGIN' } : {});
}

/* ---------- public view links (lib/share.mjs) ---------- */
const shares = new Shares({ file: path.join(DATA, 'share.json') }); shares.audit = new Audit({ file: path.join(DATA, 'share-audit.jsonl') });  const SHI = new ShareItems({ file: path.join(DATA, 'share-items.json'), dir: path.join(DATA, 'share-items'), audit: shares.audit, dataDir: DATA, isOn: () => shares.enabled }); // one reply or one file, frozen when shared
shares.origin = SHARE_ORIGIN; // public: whatever fronts the public site routes <SHARE_ORIGIN>/s/* to SHARE_PORT; '' = no public links
const SHARE_BASE = (process.env.SHARE_BASE || `${shares.origin || ''}/s/`).replace(/\/?$/, '/');
const shareOf = (id) => { const l = shares.of(id); return { id, shared: Boolean(l), enabled: shares.enabled, suggest: Boolean(l?.suggest), desk: Boolean(l?.desk), paused: Boolean(l?.paused), desks: l ? chat.shareDesks?.mine(id) : [], url: l ? SHARE_BASE + l.token : null, at: l?.at || null }; };
// suggestions from public links (lib/share.mjs): the chat's open pages get the waiting list as {t:'suggest'} (not stored in the log)
const suggestions = new Suggestions({ file: path.join(DATA, 'suggestions.json') });
const suggestionList = (id) => suggestions.pending(id).map((x) => ({ id: x.id, name: x.name, text: x.text, at: x.at }));
const suggestPing = (v) => { v.emit({ t: 'suggest', items: suggestionList(v.id) }, { store: false }); chat.pingFeed(); };
const pushedAt = new Map(); // session id -> last push, so a burst of suggestions buzzes once
function onSuggest(id, x, ip) {
	console.log(`[share] ${id} suggestion ${x.id.slice(0, 6)} from ${ip}${x.name ? ` (${x.name})` : ''}`);
	const v = chat.views.get(id); if (v) suggestPing(v);
	if (process.env.SHARE_NOTIFY === '0' || Date.now() - (pushedAt.get(id) || 0) < 120_000) return;
	pushedAt.set(id, Date.now());
	const title = v?.status().title || 'a shared chat';
	notifier.external(['-t', `Suggestion: ${title}`.slice(0, 120), '--click', chatLink(PUBLIC_ORIGIN, id), `${x.name ? `Someone calling themselves \u201c${x.name}\u201d` : 'Someone'} suggested a message from the public link. Open the chat to send, edit or dismiss it.`], { kind: 'ask', why: 'share suggestion push', sw: 'SHARE_NOTIFY' }).catch((e) => console.error('[notify] share', e.message));
}
async function shareInfo() {
	// titles without loading every shared transcript: build's own name, a loaded view's, else Claude Code's listing
	const listed = new Map((await chat.sessions().catch(() => [])).map((x) => [x.sessionId, x.customTitle || x.summary || x.firstPrompt]));
	const titleOf = async (id) => store.session(id)?.title || chat.views.get(id)?.status().title || listed.get(id) || null;
	return { enabled: shares.enabled, base: SHARE_BASE, links: await Promise.all(shares.list().map(async (l) => ({ ...shareOf(l.id), title: await titleOf(l.id) }))) };
}
const SHARE_FILES = shareFiles({ PUBLIC, HERE, VENDOR }); // the viewer's own files, flat in /s/_/ (lib/share.mjs)
// only the Pi (TRUSTED_PROXY) and this box; the address is the Pi's X-Forwarded-For (for the rate limit), never a client's
const shareTrusted = (req) => {
	const peer = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
	if (TRUSTED_PROXY.includes(peer)) return String(req.headers['x-forwarded-for'] || '').split(',').map((x) => x.trim()).filter(Boolean).pop() || peer;
	return isLoopback(req.socket.remoteAddress || '') ? 'local' : null;
};
// its own port, set in the unit (3010; unset or 0 = no listener, so test instances open none unless asked): the public route on
// the Pi points here, never at build's own port
const SHARE_PORT = Number(process.env.SHARE_PORT || 0);
const shareDesks = chat.shareDesks = new ShareDesks({ shares, desktops }); // the chat's desktops on its link, view only (lib/share-desk.mjs)
const shareHost = makeHostCheck({ names: [SHARE_ORIGIN, SHARE_BASE, PUBLIC_ORIGIN, ...ALLOWED_HOSTS] }), shareServer = http.createServer(hostGuard(shareHost, shareHandler({ shares, chat, trusted: shareTrusted, files: (n) => (Object.hasOwn(SHARE_FILES, n) ? SHARE_FILES[n] : null), historyCut, tail: HISTORY_TAIL, suggestions, onSuggest, desks: (id) => shareDesks.forPage(id), novnc: path.join(PUBLIC, 'desktop', 'novnc'), items: SHI, audit: shares.audit, pub: PUBLIC }))); // the same DNS-rebinding Host check as build's own port (security review, 2026-12-15)
shareServer.on('upgrade', hostGuard(shareHost, (req, socket, head) => shareDesks.upgrade(req, socket, head, shareTrusted), { refuse: wsRefuse })); // the only WebSocket there: a shared desktop's picture
if (SHARE_PORT) {
	shareServer.on('error', (e) => console.error(`[share] cannot listen on ${HOST}:${SHARE_PORT}: ${e.message}`));
	shareServer.listen(SHARE_PORT, HOST, () => console.log(`public view links on ${HOST}:${SHARE_PORT} (${shares.enabled ? 'ON' : 'off'}, ${shares.links.size} chats shared)`));
}

appLinkInit(DATA);
// Local control socket (tools/build-mcp.mjs): see docs/features/build-control-and-concierge.md "Driving build from a session". A unix socket in a 0700 runtime
// dir, mode 0600, is the credential: only processes running as this user can open it, so it is treated like a local caller
// that is allowed past the passkey lock (even with LOCK_LOCAL=1). It never carries Face ID approvals or passkey management.
const CTL_WHO = { ip: 'ctl-socket', ok: true, local: true, ctl: true }; const door = openDoor((req, res) => handle(req, res), ctlTcp(), { http, who: CTL_WHO }); const mesh = wireMachines({ DATA, chat, inAccount, prefs: () => prefsLoad(), handle: (req, res) => handle(req, res), http, who: CTL_WHO, profiles: () => Promise.all(ACCOUNTS.map(async (a) => ({ name: a.name, email: (await loginFor(a.name).status()).email }))) }); // mesh: remote machines (lib/machines-wire.mjs) // the same handler and rules (`ctl: 'never'`, no /api/auth/, no browsers) on TCP with a per-chat token: Windows host mode only
// the two Shortcut paths: a valid bearer is mandatory for every caller that is not a process on this box (architecture review, 2026-11-25)
const handle = (req, res) => {
	const deny = (status, msg) => { res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', ...(req.socket.server === remoteServer ? { connection: 'close' } : {}) }); res.end(msg); }; // a refusal on the remote port ends its connection
	try { if (req.socket.server === remoteServer && cfa.http(req, deny, () => handle(req, res))) return; // through the Cloudflare Tunnel: Access must have signed it, before anything else
	const dg = door.gate(req) || mesh.door.gate(req); if (dg?.status) return deny(dg.status, dg.msg); const who = dg ? (req.socket.server === door.server ? door.who : mesh.door.who) : req.socket.server === ctlServer ? CTL_WHO : req.socket.server === remoteServer ? RA.caller(req, res) : caller(req); // dg: the TCP door (Windows host mode): Host check + the chat's token, else null (lib/ctl-tokens.mjs)
	// parsed once: `//` and the like make new URL throw, which used to escape the listener and exit the process
	let url; try { url = new URL(req.url, 'http://x'); } catch { return deny(400, 'bad URL\n'); }
	const u = url.pathname, badHost = hostRefused(req, who);
	if (badHost) { console.warn(`[denied host] ${String(req.headers.host).slice(0, 80)} ${req.method} ${u}`); return deny(403, badHost + '\n'); }
	if (who.ctl) {
		if (u.startsWith('/api/auth/')) { res.writeHead(403, { 'content-type': MIME.json }); return res.end('{"error":"not available on the control socket"}'); }
		if (req.headers.origin) { res.writeHead(403, { 'content-type': MIME.json }); return res.end('{"error":"browsers may not use the control socket"}'); }
	}
	if (!who.ok) { console.warn(`[denied] ${whoTag(who)} ${req.method} ${req.url}`); return deny(403, who.notOwner ? `${notOwnerMsg(who)}\n` : `This device (${who.ip}) is not on the list for ${PUBLIC_ORIGIN}.\n`); }
	if (who.remote && RA.gate(req, res, who, u)) return; // the remote listener with no paired device: the pairing page only (lib/remote-access.mjs)
	// the Shortcut has no cookie and sends no Origin: its token stands in for both, for the one endpoint it uses
	const bearerOk = SHORTCUT_PATHS.includes(u) && voice.bearer(req.headers.authorization);
	if (shortcutGate(u, who, bearerOk)) { console.warn(`[denied shortcut] ${whoTag(who)} ${req.method} ${u}`); return deny(401, 'bearer token required\n'); }
	const shortcut = bearerOk;
	if (!shortcut && !(who.remote ? RA.originOk(req, who) : originOk(req, who))) { console.warn(`[denied origin] ${req.headers.origin} ${req.method} ${req.url}`); return deny(403, 'cross-site request refused\n'); }
	if (!shortcut && !who.ctl && !who.remote && !unlockedBy(req, who) && !OPEN_WHILE_LOCKED.test(u)) { res.writeHead(401, { 'content-type': MIME.json, 'cache-control': 'no-store' }); return res.end('{"error":"locked"}'); }
	sawApp(req.headers['user-agent']); // the iPhone app is in use: notifications link into it (lib/applink.mjs)
	route(req, res, who, url).catch((err) => {
		const status = err.status || 500;
		if (status >= 500) console.error(err);
		if (res.headersSent) return res.end();
		req.resume();
		json(res, status, { error: err.status ? err.message : 'Something broke on the server. It has been logged.' });
	});
	} catch (err) { console.error(err); if (!res.headersSent) deny(500, 'Something broke on the server. It has been logged.\n'); else res.end(); }
};
const server = http.createServer(handle);
// a file sent to a desktop or shared from a phone (routes/desktop.mjs, routes/share-upload.mjs: up to 512 MB / SHARE_MAX 2 GB) can take longer
// than Node's 5 min default on a slow uplink (2 GB at 10 Mbit/s: 27 min); headers still have to arrive within headersTimeout (60 s)
server.requestTimeout = 3 * 3600_000;
/* The desktop stream (lib/desktop.mjs): WebSocket /api/desktop/<id>/ws?t=<ticket>, on build's own listener only (never the control
   socket or the public share listener, which have no upgrade handler). The same gates as /api: the caller (Pi + allowed XFF, or this
   box), the Origin (a browser always sends one on a WebSocket; only local callers may leave it out), the passkey lock, and a
   one-time 30 s ticket from POST /api/desktop/<id>/ticket. Then frames ↔ the desktop's 0600 unix socket (lib/wsbridge.mjs). */
const onUpgrade = async (req, socket, head) => {
	socket.on('error', () => {}); const wsRefuse = (sock, status, why) => { console.warn(`[desktop] refused WS ${String(req.url).split('?')[0].slice(0, 80)} from ${req.headers['x-forwarded-for'] || req.socket.remoteAddress}: ${status} ${String(why).slice(0, 120)}`); return refuseWs(sock, status, why); }; // every refusal says why in the log (a viewer stuck on "Connection lost", 2026-12-19)
	let gone = false; socket.once('close', () => { gone = true; }); // it may leave while ensure() waits (an attach display's server starting)
	try { const cfNo = req.socket.server === remoteServer ? await cfa.ws(req) : null; if (cfNo) return wsRefuse(socket, cfNo.status, cfNo.why); // the Cloudflare Tunnel first, while X-Forwarded-For is still there (lib/cf-access.mjs)
		const who = req.socket.server === remoteServer ? RA.caller(req) : caller(req), badHost = hostRefused(req, who);
		let url; try { url = new URL(req.url, 'http://x'); } catch { return wsRefuse(socket, 400, 'bad URL'); }
		if (badHost) { console.warn(`[denied host] ${String(req.headers.host).slice(0, 80)} WS ${url.pathname}`); return wsRefuse(socket, 403, badHost); }
		if (!who.ok) { console.warn(`[denied] ${whoTag(who)} WS ${url.pathname}`); return wsRefuse(socket, 403, who.notOwner ? notOwnerMsg(who) : `This device (${who.ip}) is not on the list for ${PUBLIC_ORIGIN}.`); }
		const m = /^\/api\/desktop\/(\d{1,4}|t-[a-z0-9._-]{1,40}|m-[a-z0-9-]{1,60}(?:\.[0-9]{1,4})?)\/(ws|audio)$/.exec(url.pathname); // the picture (RFB) or the sound (raw PCM); t-<name>: a tunnel machine
		if (!m) return wsRefuse(socket, 404, 'no such socket');
		const origin = req.headers.origin;
		if (who.remote ? !RA.wsOk(req, who) : origin ? !ORIGINS.has(origin) : !who.local) { console.warn(`[denied origin] ${origin} WS ${url.pathname}`); return wsRefuse(socket, 403, 'cross-site request refused'); }
		if (!unlockedBy(req, who)) return wsRefuse(socket, 401, 'locked');
		const id = m[1];
		if (!desktops.has(id)) return wsRefuse(socket, 404, `no desktop :${id}`);
		if (!desktops.take(id, url.searchParams.get('t'))) { console.warn(`[desktop] bad ticket for :${id} from ${whoTag(who)}`); return wsRefuse(socket, 403, 'ticket missing, used or expired'); }
		if (m[2] === 'audio' && !desktops.caps(id).audio) return wsRefuse(socket, 404, `no sound for :${id} (only build's own desktops have it)`);
		await desktops.ensure(id);
		if (gone || socket.destroyed) return;
		if (m[2] === 'audio') { // parec on the desktop's sink monitor, its bytes out as binary frames (writes from the page are ignored)
			const p = desktops.audioStream(id, url.searchParams.get('q') === 'hi');
			const up = Duplex.from({ readable: p.stdout, writable: new Writable({ write: (c, e, cb) => cb() }) });
			p.on('error', (e) => { console.error(`[desktop] sound for :${id}: ${e.message}`); try { up.destroy(); } catch {} }); // a failed spawn must not take the server down
			if (!wsBridge(req, socket, head, up, { onClose: () => { try { p.kill(); } catch {} } })) { try { p.kill(); } catch {} return; }
			p.on('exit', () => { try { up.destroy(); } catch {} });
			console.log(`[desktop] sound on :${id} for ${whoTag(who)}`);
			return;
		}
		const up = net.connect(desktops.sock(id));
		const t0 = Date.now();
		if (wsBridge(req, socket, head, up, { onClose: (why) => { desktops.viewerClose(id); console.log(`[desktop] viewer left :${id} (${whoTag(who)}) after ${Math.round((Date.now() - t0) / 1000)} s: ${why}`); } })) { desktops.viewerOpen(id); console.log(`[desktop] viewer on :${id} from ${whoTag(who)}`); }
	} catch (e) { if (!e.status) console.error('[desktop] upgrade', e); wsRefuse(socket, e.status || 500, e.status ? e.message : 'Something broke on the server. It has been logged.'); }
}; server.on('upgrade', onUpgrade);
const ctlServer = http.createServer(handle), remoteServer = REMOTE_PORT ? listenRemote(http, { port: REMOTE_PORT, host: HOST, handle, onUpgrade, localPort: PORT }) : null; door.listen(); // remote access: off unless REMOTE_PORT is set (lib/remote-access.mjs)

chat.watchRestart(); chat.resumeAfterRestart().catch((e) => console.error('[restart queue]', e.message)); // see watchRestart() in lib/chat.mjs
// BUILD_CTL_SOCKET='' turns it off. A socket another instance still answers on is left alone (a test instance must not steal the live one).
const CTL_SOCK = process.env.BUILD_CTL_SOCKET ?? (process.env.XDG_RUNTIME_DIR ? path.join(process.env.XDG_RUNTIME_DIR, 'build-ctl.sock') : '');
let ctlOwned = false;
if (CTL_SOCK) {
	const alive = await new Promise((ok) => { const c = net.connect(CTL_SOCK); c.on('connect', () => (c.destroy(), ok(true))); c.on('error', () => ok(false)); });
	if (alive) console.warn(`[ctl] ${CTL_SOCK} is in use by another instance: not listening on it`);
	else { ctlServer.on('error', (e) => console.warn(`[ctl] cannot listen on ${CTL_SOCK}: ${e.message}; control socket off`)); try { unlinkSync(CTL_SOCK); } catch {} ctlServer.listen(CTL_SOCK, () => { ctlOwned = true; chmodSync(CTL_SOCK, 0o600); console.log(`control socket ${CTL_SOCK}`); }); } // an unusable folder (a container without its runtime tmpfs) = no socket, not a crash
}
server.listen(PORT, HOST, () => console.log(`build on ${HOST}:${PORT} · data ${DATA} · allow ${ALLOW.join(', ') || '(local only)'}`));
chat.warmModels().then((n) => console.log(n ? `model list: ${n} rows from Claude Code` : 'model list: kept the cached rows')); // never awaited: the page is served either way
// and again every 6 h, so a Claude Code upgrade's new models show without a restart (a session waking also refreshes it)
setInterval(() => chat.warmModels().then((n) => n && console.log(`model list: ${n} rows from Claude Code (refresh)`)), 6 * 3600_000).unref();

let stopping = false; const writers = () => stateWriters({ board, prefs: () => prefsWrite, follows, outbox, bgReplies, cnotes, commands: chat.commands, devices, tools, loginExpiry, recentFiles, compactLog: chat.compactLog, records, glossary }); // background state files a stop waits for (lib/shutdown.mjs)
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, async () => {
	if (stopping) return; stopping = true; console.log(`${sig}: putting sessions to sleep`);
	try {
		wakes.stop(); try { await restartWakes.ready; await recordInterrupted({ chat, wakes, dataDir: DATA }); } catch (e) { console.error('[restart wakes]', e.message); } await restartWakes.clear(); // stop: a time trigger coming due now would start a claude the stop kills; then, at a deploy's restart (deploy.sh wrote restart-wakes.json), chats working now get an after-restart wake (lib/restart-wakes.mjs)
		desktops.stopTimer(); // own desktops keep running (their units are outside build); attach servers end with build
		server.close(); ctlServer.close(); door.close(); remoteServer?.close(); try { if (ctlOwned) unlinkSync(CTL_SOCK); } catch {}
		for (const v of chat.views.values()) { for (const res of v.subs) { try { res.end(); } catch {} } v.subs.clear(); }
		for (const l of logins.values()) l.cancel(); jobs.stopTimers?.();
		await chat.shutdown(); } catch (e) { console.error('[stop]', e?.stack || e); } finally { await drainWriters(writers()).catch(() => {}); store.flush(); process.exit(0); } // a throw above still writes the files and exits
});
process.on('uncaughtException', crashStop({ chat, wakes, dataDir: DATA })); // a throw in a timer or event callback: no async stop on suspect state; record working chats, flush, exit 1 (systemd restarts it)
process.on('unhandledRejection', (err) => console.error('unhandledRejection', err));
