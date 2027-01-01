// Which checks a change needs, from the files it touches (2026-12-01, Ben: "go for it" on docs/research/2026-12-01-faster-checks-proposal.md).
//   node test/scope.mjs [base]       (from app/; base defaults to master) prints the changed files' perf groups and smoke checks:
//     perf: required api | page | api,page   ->  node test/perf/run.mjs --quick --only=<that> BEFORE the merge (a request-path or page-boot file changed)
//     perf: after merge (<groups>; ...)       ->  no perf run before the merge: the perf watch measures master after the deploy
//     perf: none                              ->  no perf run
//     smoke: all | none | <check> <check> ...  ->  npm run smoke -- --changed   runs exactly that list (smoke-run.mjs imports smokeFor)
//                                               a passing run is recorded; deploy/ship.sh refuses a change whose list has no pass on record (test/smoke-gate.mjs)
// Changed = committed since the merge-base with base, plus uncommitted and untracked files.
// The smoke map is by feature: every stub boots the whole page, so a file the map does not know, or one the whole page shares (app.js,
// index.html, js/core.js, the stub harness), means the full smoke. A page change always adds CORE (the boot checks, ~1 s each).
// When you add a page module or a smoke check, add it to SMOKE_MAP (an unknown module falls back to the full smoke, so forgetting is
// slow, never unsafe). A '*' at the end of a name matches every check that starts with it.
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';

const CORE = ['boot-stub', 'views-stub']; // (smoke-stub dropped 2026-12-19: every assertion it made is repeated by views-, viewer- and cards-stub)
// files the whole page shares, or the smoke harness itself: the full smoke
const ALL = [/^app\/public\/(app\.js|index\.html|sw\.js|js\/core\.js)$/, /^app\/lib\/page-html\.mjs$/, /^app\/test\/(page-stub|smoke-run|smoke)\.(mjs|sh)$/, /^app\/test\/lib\/(?!.*-stub-body\.mjs$|fake-vault\.mjs$|authenticator\.mjs$)/, /^app\/package(-lock)?\.json$/];
// app.css is not in ALL (2026-12-16, Ben approved docs/research/2026-12-16-deploy-pipeline-streamline.md B2): it maps to CORE plus the layout checks,
// one or two per surface (sidebar, header, transcript, composer, file viewer, sheets, phone and desktop shell). The nightly run does the full list.
const LAYOUT = ['sidebar-stub', 'sidebar-fit-stub', 'header-fit-stub', 'tap-targets-stub', 'transcript-stub', 'theme-md-stub', 'composer-stub', 'viewer-stub', 'sheets-stub', 'session-phone-stub', 'shell-desktop-stub'];
// Perf before the merge is for the request path and the page boot only (Ben, 2026-12-16, B1: "Perf before merge only for request-path/page-boot files; a perf watch
// after deploy plus a nightly full smoke and perf"). Any other change that touches a perf group is measured by the perf watch on master after the deploy
// (deploy/perf-watch.sh). The sidebar list is chat.list() behind routes/sessions.mjs (lib/session-index.mjs, lib/transcripts.mjs read the files), chat open is
// chat.view() / the feed; auth.mjs and gate.mjs run on every request.
// public/js/*.js is OFF this list on purpose: the perf watch covers it, and making every page module HOT would bring back perf before every page merge.
// the page boot is the page's shell (app.js, index.html, js/core.js, sw.js), what serves it (lib/page-html.mjs, lib/http.mjs) and server.mjs.
const HOT = [/^app\/server\.mjs$/, /^app\/lib\/(chat|feed[\w-]*|session-index|transcripts|page-html|http|auth|gate)\.mjs$/, /^app\/routes\/(sessions|feed)\.mjs$/, /^app\/public\/(app\.js|index\.html|sw\.js|js\/core\.js)$/];
// page files -> the checks that cover them (beyond CORE)
const SMOKE_MAP = [
	[/^app\/public\/js\/(sidebar|row-parts|inline-md|row-drag|move-chat|marks|calm-order|pinned-projects|fold-motion)\.js$/, ['sidebar-stub', 'status-chip-stub', 'sidebar-fit-stub', 'move-stub', 'e2e-sections', 'e2e-group-more', 'e2e-shortcuts']],
	[/^app\/(public\/js\/whats-new\.js|test\/e2e-whats-new\.mjs|lib\/release-notes(-core)?\.mjs|routes\/release-notes\.mjs)$/, ['e2e-whats-new', 'shell-*', 'sheets-more-stub']], // What's new: the page, the toast, the Settings rows (the check starts its own instance)
	[/^app\/public\/js\/win-chrome\.js$/, ['e2e-frame-open']], // the Windows app's window chrome: active only inside apps/windows (checked there by hand), nothing in a browser
	[/^app\/public\/js\/mac-chrome\.js$/, ['e2e-mac-popout-bar', 'e2e-frame-open']], // the Mac app's window chrome: active only inside apps/macos (checked there by hand), nothing in a browser
	[/^app\/public\/js\/frame-open\.js$/, ['e2e-frame-open']], // opens the framed pages' windows: started only by mac-chrome/win-chrome (inside the apps), nothing in a browser; unit test frame-open.test.mjs
	[/^app\/(public\/js\/qt-panel\.js|test\/e2e-qt-panel\.mjs)$/, ['e2e-qt-panel', 'sheets-stub']], // the Mac app's Quick thought panel page (?panel=thought)
	[/^app\/(public\/js\/speech-vol\.js|public\/voice\/(voice\.js|index\.html)|test\/e2e-speech-vol\.mjs)$/, ['e2e-speech-vol']], // Claude's voice volume and mute (Settings, keys, Read aloud, the voice page)
	[/^app\/public\/js\/updates\.js$/, ['updates-voice-stub']], // Settings → Updates (opened from Address and version)
	[/^app\/(public\/js\/turn-cards\.js|test\/turnplan-fold-stub\.mjs)$/, ['turnplan-fold-stub', 'transcript-stub']], // the turn's checklist and recap cards (TodoWrite / task tools / wrap_up), the checklist's fold
	[/^app\/public\/js\/keys\.js$/, ['e2e-keys-platform', 'shell-*', 'stash-stub', 'sheets-stub']], // keys on every platform, layout and IME
	[/^app\/public\/js\/row-double\.js$/, ['native-windows-stub', 'sidebar-stub']], // a double-click on a row pops the chat out (in a browser: e2e-popout, by hand)
	[/^app\/public\/js\/row-menu-key\.js$/, ['e2e-shortcuts', 'sidebar-stub']], // a sidebar row's menu from the keyboard
	[/^app\/public\/js\/(shortcuts|chat-sheets|tabkeys)\.js$/, ['e2e-shortcuts', 'e2e-link-rclick', 'sheets-stub']], // the shortcut list and the keys it adds (docs/features/keyboard-shortcuts.md)
	[/^app\/(public\/js\/group-more\.js|test\/e2e-group-more\.mjs)$/, ['e2e-group-more', 'e2e-sections', 'sidebar-stub']], // one Show more / Show less for Pinned, pinned projects and sections (the check starts its own instance)
	[/^app\/test\/coast-tap-stub\.mjs$/, ['coast-tap-stub']], // the ↓ button mid-coast on a phone (initCoastTap in js/gesture.js)
	[/^app\/(public\/js\/sidebar-jump\.js|test\/e2e-sidebar-jump\.mjs)$/, ['e2e-sidebar-jump']], // the sidebar's jump buttons (the check starts its own instance)
	[/^app\/(public\/js\/(sections|sidebar-drag)\.js|lib\/sections\.mjs|routes\/sections\.mjs)$/, ['e2e-sections', 'e2e-group-more', 'sidebar-stub', 'status-chip-stub']], // custom sidebar sections (the check starts its own instance)
	[/^app\/public\/js\/(composer|upload)\.js$/, ['e2e-uploads', 'composer-stub', 'swipe-send-stub', 'swipe-down-stub', 'send-centre-stub', 'composer-scroll-stub', 'stash-stub', 'e2e-card-drafts', 'typing-jitter-stub']],
	[/^app\/public\/js\/stash\.js$/, ['stash-stub', 'composer-stub', 'composer-scroll-stub']],
	[/^app\/public\/js\/btw\.js$/, ['composer-stub', 'btw-shade-stub']], // /btw side chat: btw-shade-stub the bottom shade (drag, keys, hide/show, files pane); e2e-sidechat-ui (real claude) the rest
	[/^app\/(public\/js\/chat-sheets\.js|test\/btw-shade-stub\.mjs)$/, ['btw-shade-stub']], // the files pane's Side chats Show / Hide
	[/^app\/public\/js\/(injected|sysmsg)\.js$/, ['e2e-not-from-ben', 'transcript-stub', 'session-*']],
	[/^app\/public\/js\/(transcript|markdown)\.js$/, ['e2e-md-tasks', 'e2e-not-from-ben', 'transcript-stub', 'stream-scroll-stub', 'theme-md-stub', 'e2e-glide', 'e2e-inline', 'e2e-link-rclick', 'e2e-applinks', 'e2e-file-guess', 'session-*']],
	[/^app\/public\/js\/theme\.js$/, ['theme-md-stub']],
	[/^app\/public\/js\/(history|scroll-memory|session|model-label|view-history)\.js$/, ['session-*', 'e2e-glide', 'transcript-stub', 'header-fit-stub', 'typing-jitter-stub']], // typing-jitter-stub: the suggestion editor (session.js) and following the end (scroll-memory.js)
	[/^app\/public\/js\/(marks|session|sysmsg|notices|transcript|markdown)\.js$/, ['marks-title-stub']], // the header's colour and title, marks the list does not name (GET /api/marks, 2026-12-21)
	[/^app\/public\/js\/(find|shell)\.js$/, ['shell-*', 'popout-chat-stub', 'native-windows-stub']],
	[/^app\/(public\/js\/(native-windows|sidebar|viewer|chat-sheets)\.js|test\/native-windows-stub\.mjs)$/, ['native-windows-stub']], // windows in the iPad app: active only inside it (the app's side is checked on the simulator, workspace/ios-voice)
	[/^app\/public\/js\/focus\.js$/, ['focus-return-stub', 'sheets-stub', 'e2e-shortcuts']],
	[/^app\/public\/js\/(sheets|chat-sheets|keylist|thought-fly)\.js$/, ['e2e-quick-find', 'sheets-stub', 'composer-scroll-stub', 'sheets-more-stub', 'swipe-send-stub', 'thought-fly-stub', 'move-stub', 'e2e-default-folder', 'swipe-close-stub', 'effort-slider-stub']],
	[/^app\/public\/js\/folder-pick\.js$/, ['e2e-default-folder', 'sheets-stub', 'sheets-more-stub', 'move-stub']],
	[/^app\/(lib\/default-folder\.mjs|routes\/projects\.mjs)$/, ['e2e-default-folder']], // server code the check runs for real (it starts its own instance)
	[/^app\/public\/js\/activity\.js$/, ['activity-stub', 'workflow-stub']],
	[/^app\/public\/js\/(compaction|activity|session|sysmsg|chat-sheets|composer)\.js$/, ['compaction-stub']], // Auto-compact at, the context ring, the compaction row (2026-12-13)
	[/^app\/public\/js\/(wake-marks|sidebar|sections|pinned-projects|session|chat-sheets)\.js$/, ['e2e-wake-marks']], // the wake-up clock (2026-12-11)
	[/^app\/public\/js\/cards\.js$/, ['cards-stub', 'e2e-questions', 'e2e-questions-scroll', 'e2e-card-drafts']],
	[/^app\/lib\/card-drafts\.mjs$/, ['e2e-card-drafts']], // the check runs it for real in its scripted /api/prefs
	[/^app\/public\/js\/file-guess\.js$/, ['e2e-file-guess', 'e2e-inline', 'e2e-link-rclick']],
	[/^app\/public\/js\/(viewer|viewer-split)\.js$/, ['viewer-stub', 'viewer-split-stub', 'viewer-follow-stub', 'files-arrows-stub', 'files-sort-stub', 'e2e-zoom', 'e2e-inline', 'e2e-link-rclick', 'e2e-office', 'e2e-md-zoom', 'e2e-live-keep', 'e2e-outline', 'swipe-close-stub', 'e2e-file-places', 'e2e-file-guess', 'e2e-md-inline', 'e2e-media-overlay', 'popout-chat-stub', 'e2e-csv', 'ipad-stub', 'pull-interrupt-stub', 'split-pull-stub']],
	[/^app\/public\/js\/csv-[a-z]+\.js$/, ['e2e-csv', 'e2e-file-places']], // the CSV table, its worker, parser and charts
	[/^app\/(public\/js\/model-view\.js|lib\/vendor3d\.mjs)$/, ['e2e-model-view']], // 3D models in the viewer (starts its own instance)
	[/^app\/public\/(js\/(dbc-[a-z]+|can-formats)\.js|dbc-view\.css)$/, ['e2e-dbc-view']], // CAN databases in the viewer (starts its own instance)
	[/^app\/public\/js\/files-recent\.js$/, ['viewer-stub', 'files-arrows-stub', 'files-sort-stub', 'ipad-stub']], // the files pane's Recent section (the e2e-files-recent.mjs check is run by hand, like e2e-pins)
	[/^app\/public\/js\/file-places\.js$/, ['e2e-file-places', 'e2e-live-keep', 'viewer-follow-stub', 'popout-chat-stub']], // each file's place in the viewer
	[/^app\/public\/js\/media-overlay\.js$/, ['e2e-media-overlay', 'e2e-md-inline', 'viewer-stub']], // the media overlay (desktop)
	[/^app\/public\/js\/md-zoom\.js$/, ['e2e-md-zoom', 'viewer-stub', 'e2e-live-keep']],
	[/^app\/public\/js\/(office|sheet)-view\.js$/, ['e2e-office', 'e2e-inline']], // Word/Excel/PowerPoint in replies and the viewer; a spreadsheet's sheet tabs (2026-12-23)
	[/^app\/public\/js\/(outline|zoom-doc|text-layer)\.js$/, ['e2e-text-layer', 'e2e-outline', 'e2e-md-zoom', 'e2e-zoom', 'e2e-office', 'e2e-live-keep', 'viewer-stub', 'e2e-file-places', 'e2e-md-inline']], // the Outline panel (Markdown and PDF), the PDF page view
	[/^app\/public\/js\/(md-tables|table-tools)\.js$/, ['e2e-md-zoom', 'viewer-stub', 'theme-md-stub', 'transcript-stub', 'e2e-inline']],
	[/^app\/public\/js\/(convo|signin)\.js$/, ['convo-stub', 'convo-extra-stub', 'sheets-more-stub', 'cards-stub', 'e2e-login-expiry']], // signin.js also holds the sign-in's end line and Renew in App Settings and the #/signin/<profile> link
	[/^app\/(lib\/login-expiry\.mjs|lib\/login\.mjs|routes\/accounts\.mjs)$/, ['e2e-login-expiry']], // the sign-in expiry monitor: the check starts its own instance with a stand-in claude (Settings rows, Renew, the #/signin/<profile> link)
	[/^app\/public\/js\/voice-actions\.js$/, ['convo-stub']],
	[/^app\/public\/js\/(spoken-view|speech-split)\.js$/, ['spoken-view-stub', 'transcript-stub', 'theme-md-stub']], // conversation mode's shown-only folds and Spoken button (2026-12-13)
	[/^app\/public\/js\/lexicon-pref\.js$/, ['sheets-more-stub', 'chatterbox-voice-stub']], // Settings → Pronunciations // spoken screen actions and the correction chip (loaded on first use; e2e-voice-actions.mjs covers it, run by hand with an instance)
	[/^app\/public\/(js\/(meetings|meeting-view|meeting-live|memory|memory-recap|memory-tree|memory-links)\.js|meeting\/)/, ['e2e-meetings-ui', 'e2e-meeting-host', 'convo-stub', 'convo-extra-stub']],
	[/^app\/public\/js\/(board|jobs|term-host|viz-host|desk-host|desk-pip|keyhints)\.js$/, ['views-stub', 'sheets-stub', 'gesture-conflicts-stub']],
	[/^app\/public\/js\/search-all\.js$/, ['e2e-search-all']],
	[/^app\/(public\/js\/quick-find\.js|lib\/(find|outbox|search|search-worker)\.mjs|routes\/(search|outbox)\.mjs)$/, ['e2e-quick-find', 'e2e-quick-find-refs']],
	[/^app\/(public\/js\/quick-find-refs\.js|lib\/(find-refs|refs)\.mjs)$/, ['e2e-quick-find-refs', 'e2e-quick-find']],
	[/^app\/public\/js\/notices\.js$/, ['sheets-more-stub', 'cards-stub', 'notice-swipe-stub', 'gesture-conflicts-stub', 'e2e-notice-dismiss']],
	[/^app\/public\/js\/chatterbox-voice\.js$/, ['chatterbox-voice-stub']], // Chatterbox voices in App Settings (loaded on first use; the /voice/ page's sheet loads it too)
	[/^app\/(public\/(js\/devices\.js|pair\/[\w.-]+)|lib\/(devices|remote-access|host-check|qr|local-ca|cf-access)\.mjs|routes\/devices\.mjs)$|^docker\/Caddyfile\.lan$/, ['e2e-remote-access', 'e2e-remote-lan']], // remote access: pairing page, Settings → Phones and other devices (the checks start their own instance with a remote port; -lan also a real Caddy with docker/Caddyfile.lan)
	[/^app\/public\/js\/(settings|apicost|tools-sheet)\.js$/, ['chatterbox-voice-stub', 'sheets-more-stub', 'cards-stub', 'e2e-wall-power', 'usage-pace-stub']],
	[/^app\/public\/js\/wallpower\.js$/, ['e2e-wall-power']], // the wall-power cell in the host meters
	[/^app\/public\/js\/usage-pace\.js$/, ['usage-pace-stub']], // the pace tick on the plan usage bars
	[/^app\/public\/js\/faceid\.js$/, ['vault-page-stub', 'vault-sheet-stub', 'cards-stub']], // Face ID over the vault's challenge (Vault page, chat Secrets sheet, approval cards)
	[/^app\/public\/js\/vault-sheet\.js$/, ['vault-sheet-stub']], // Secrets for this chat (opened from the chat settings sheet)
	[/^app\/public\/js\/(share-sheet|item-links|reply-text)\.js$/, ['sheets-stub', 'sheets-more-stub']], // public links: the chat sheet's rows, links to one item, one reply or file (loaded on first use); by hand with an instance that has SHARE_PORT: e2e-share-links.mjs, e2e-share-items.mjs
	[/^app\/public\/js\/vault-page\.js$/, ['vault-page-stub', 'sheets-more-stub']], // the Vault page (opened from App Settings)
	[/^app\/test\/lib\/(fake-vault|authenticator)\.mjs$/, []], // the fake vault daemon (vault.test.mjs, e2e-vault.mjs) and the test passkey: no smoke check loads them
	[/^app\/public\/js\/swipe-away\.js$/, ['notice-swipe-stub', 'swipe-close-stub', 'sheets-stub', 'viewer-stub', 'gesture-conflicts-stub', 'ipad-stub', 'effort-slider-stub']],
	[/^app\/public\/js\/(gesture|viewer)\.js$/, ['ipad-stub', 'pull-interrupt-stub', 'pane-edges-stub', 'split-pull-stub']],
	[/^app\/public\/js\/gesture\.js$/, ['side-pull-stub']], // the wide sidebar follows the swipe (2026-12-24; app.js runs the full list)
	[/^app\/public\/js\/(swipe-away|viewer)\.js$/, ['pane-sweep-stub']], // a sweep at a finger's pace (every pixel, as iOS reports it) closes the files pane from all over it (2026-12-23)
	// pages of their own, outside the main page: no smoke check loads them (they have their own e2e scripts)
	[/^app\/public\/(terminal\/term|viz\/viz)\.js$/, ['e2e-frame-open']], // their nativeOpen(): windows through build's page in the apps
	[/^app\/public\/(voice|desktop|terminal|viz|concepts|share|fonts)\//, []],
	[/^app\/public\/[^/]+\.(png|ico|svg|gif|webmanifest)$/, []],
	// server code that a smoke check runs for real (e2e-meetings-ui starts its own instance)
	[/^app\/(lib|routes)\/meet/, ['e2e-meetings-ui', 'e2e-meeting-host']],
	[/^app\/(lib\/(office|files)\.mjs|routes\/files\.mjs)$/, ['e2e-office', 'e2e-outline', 'e2e-text-layer', 'e2e-machine-files']],
	[/^(app\/(public\/js\/(machines|machine-pick)\.js|lib\/(remote-cache|remote-machine)\.mjs|test\/e2e-machine-files\.mjs)|agent\/handlers\.mjs)$/, ['e2e-machine-files', 'sheets-more-stub']], // paired machines: Settings → Machines, and the viewer on a machine's files (the check starts its own relay, agent and instance)
	[/^app\/lib\/pdf-text\.mjs$/, ['e2e-text-layer']],
	[/^app\/lib\/(pdf-outline|docx-headings)\.mjs$/, ['e2e-outline']] // e2e-office starts its own instance: real LibreOffice conversions
];
// server files -> the smoke checks that run them for real: each starts a THROWAWAY instance of this checkout's server (test/instance.sh) and drives
// the real page against it, so a server change that breaks the page is caught before the merge (2026-12-22, audit TEST-1 / CI-7). Stub checks are
// never named here: they run a fake API, so a server change cannot reach them. A server file this list (or SMOKE_MAP) does not name gets no smoke.
// Areas with no instance-backed check in the smoke list yet (public share links: e2e-share*.mjs need SHARE_PORT and are run by hand) stay out.
const SERVER_MAP = [
	// the request path every page uses: boot, the chat list, opening a chat, the feed (the HOT list's server side)
	[/^app\/(server\.mjs|lib\/(chat|feed[\w-]*|session-index|transcripts|http|auth|gate)\.mjs|routes\/(sessions|feed|app|pins|prefs)\.mjs)$/, ['e2e-sidebar-jump', 'e2e-shortcuts', 'e2e-file-guess']],
	[/^app\/(lib\/notify\.mjs|routes\/push\.mjs)$/, ['e2e-notice-dismiss']], // toasts and their dismissal on every open page
	[/^app\/(lib\/files\.mjs|routes\/(files|previews)\.mjs)$/, ['e2e-file-guess', 'e2e-csv', 'e2e-file-places']], // the viewer on real files
	[/^app\/(lib\/(search|recent-files)\.mjs|routes\/search\.mjs)$/, ['e2e-search-all']],
	[/^app\/(lib\/wallpower\.mjs|routes\/host\.mjs)$/, ['e2e-wall-power']]
];
const PAGE_BOOT = /^app\/public\/(app\.js|app\.css|index\.html|sw\.js|js\/[^/]+\.js)$/; // loaded by the page at boot: the page perf group
const MAPS = [...SMOKE_MAP, ...SERVER_MAP];
const SERVER = /^app\/(server\.mjs|lib\/|routes\/)/;                                        // the api perf group

/** checks: the smoke runner's check names (for '*' and for a changed check script). Returns { perf: [...groups], perfRequired: a request-path or page-boot file changed (perf before the merge), hot: those files, smoke: 'all' | [...], why: {file: reason} } */
export function scopeOf(files, checks = []) {
	const perf = new Set(), smoke = new Set(), why = {}, hot = []; let all = false;
	const add = (names) => { for (const n of names) { if (n.endsWith('*')) { for (const c of checks) if (c.startsWith(n.slice(0, -1))) smoke.add(c); } else smoke.add(n); } };
	for (const f of files) {
		if (PAGE_BOOT.test(f)) perf.add('page');
		if (SERVER.test(f)) perf.add('api');
		if (HOT.some((r) => r.test(f))) hot.push(f);
		if (f === 'app/public/app.css') { add(CORE); add(LAYOUT); why[f] = 'the stylesheet: the layout checks (sidebar, header, transcript, composer, viewer, sheets)'; continue; }
		if (ALL.some((r) => r.test(f))) { all = true; why[f] = 'shared by the whole page: full smoke'; continue; }
		const body = /^app\/test\/lib\/([^/]+)-stub-body\.mjs$/.exec(f)?.[1]; // the shared body of a split check (session-stub-body -> session-*)
		if (body) { add([`${body}-*`]); why[f] = 'the body of split smoke checks'; continue; }
		const gold = /^app\/test\/([^/]+)\.golden\.json$/.exec(f)?.[1]; // a golden belongs to its check, or to the halves split from it (session-stub -> session-*)
		if (gold) { add([checks.includes(gold) ? gold : gold.replace(/-stub$/, '-*')]); why[f] = 'the golden of a smoke check'; continue; }
		const check = /^app\/test\/([^/]+)\.mjs$/.exec(f)?.[1];
		if (check && checks.includes(check)) { add([check]); why[f] = 'a smoke check'; continue; }
		// EVERY entry that names the file counts (a file such as chat-sheets.js is in several); an entry with no checks adds none and hides no other
		const hits = MAPS.filter(([r]) => r.test(f));
		if (hits.length) { const names = [...new Set(hits.flatMap(([, n]) => n))]; if (f.startsWith('app/public/') && names.length) add(CORE); add(names); why[f] = names.length ? names.join(' ') : 'no smoke check loads it'; continue; }
		if (f.startsWith('app/public/')) { all = true; why[f] = 'a page file the map does not know: full smoke (add it to SMOKE_MAP in test/scope.mjs)'; continue; }
		why[f] = 'no smoke'; // server code, tests, docs, scripts, tools, deploy
	}
	return { perf: ['api', 'page'].filter((g) => perf.has(g)), perfRequired: hot.length > 0, hot, smoke: all ? 'all' : [...smoke].filter((n) => !checks.length || checks.includes(n)), why };
}

/** the files changed against base (committed since the merge-base, uncommitted, untracked), repo-relative */
// the branch to compare with: master where it exists (the main tree), else main (the public export's branch)
export function defaultBase(cwd = process.cwd()) {
	try { execFileSync('git', ['rev-parse', '--verify', '-q', 'master'], { cwd, stdio: 'ignore' }); return 'master'; } catch { return 'main'; }
}

export function changedFiles(base = defaultBase(cwd), cwd = process.cwd()) {
	const g = (...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
	const mb = g('merge-base', 'HEAD', base);
	const out = new Set([...g('diff', '--name-only', mb).split('\n'), ...g('ls-files', '--others', '--exclude-standard', '--full-name', ':/').split('\n')]);
	out.delete(''); return [...out].sort();
}

if ((() => { try { return realpathSync(process.argv[1]) === import.meta.filename; } catch { return false; } })()) {
	const base = process.argv[2] || defaultBase();
	const { CHECK_NAMES } = await import('./smoke-run.mjs');
	const files = changedFiles(base), s = scopeOf(files, CHECK_NAMES);
	console.log(`changed against ${base}: ${files.length} file(s)`);
	for (const f of files) console.log(`  ${f}: ${s.why[f]}`);
	const cmd = `node test/perf/run.mjs --quick${s.perf.length === 1 ? ` --only=${s.perf[0]}` : ''}`;
	console.log(s.perf.length && s.perfRequired ? `perf: required ${s.perf.join(',')}   (${cmd}; because of ${s.hot.join(', ')})`
		: s.perf.length ? `perf: after merge (${s.perf.join(',')}; the perf watch measures master after the deploy: no perf run before the merge)` : 'perf: none');
	console.log(`smoke: ${s.smoke === 'all' ? 'all   (npm run smoke)' : s.smoke.length ? `${s.smoke.join(' ')}   (npm run smoke -- --changed)` : 'none'}`);
}
