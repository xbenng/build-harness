// Chat links in build's own pushes (board, voice, share suggestions: the --click argv) open the native iPhone app "Build" (ios-voice, web-shell) when it is in use.
// The app registers the URL scheme buildapp:// (buildapp://s/<id> opens that chat; buildapp://<route> = https://…/#/<route>).
// A request whose User-Agent carries "BuildApp/" means the app is installed and signed in; for 8 days after the last one, chat
// links in notifications use buildapp://. Its free signing lasts 7 days, so an app that stopped being used falls back to https.
// APP_LINKS=0 turns it off.
import { promises as fs } from 'node:fs';
import { loadStateSync } from './store.mjs';
import path from 'node:path';

const WINDOW = 8 * 86400_000;
let file = null, seenAt = 0, savedAt = 0, readOnly = false;

export function appLinkInit(dataDir) {
	file = path.join(dataDir, 'app-seen.json');
	const r = loadStateSync(file, () => ({})); seenAt = Number(r.data.at) || 0; readOnly = !r.writable; // unreadable: left as it is (lib/store.mjs)
	savedAt = seenAt;
}

export function sawApp(ua, now = Date.now()) {
	if (!/\bBuildApp\//.test(ua || '')) return false;
	seenAt = now;
	if (file && !readOnly && now - savedAt > 3600_000) { savedAt = now; fs.writeFile(file, JSON.stringify({ at: now })).catch(() => {}); }
	return true;
}

export function appInUse(now = Date.now()) { return process.env.APP_LINKS !== '0' && seenAt > 0 && now - seenAt < WINDOW; }

export function chatLink(origin, id, now = Date.now()) {
	return appInUse(now) ? `buildapp://s/${encodeURIComponent(id)}` : `${origin}/#/s/${id}`;
}

export function _reset() { file = null; seenAt = 0; savedAt = 0; } // tests
