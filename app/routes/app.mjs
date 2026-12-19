// The iPhone app's sign-in (Ben, 2026-11-16: the app signs in with Google like a browser; nothing is let past the Pi's gate on a
// token). The app opens this address in iOS's sign-in sheet (ASWebAuthenticationSession): the Pi sends an unsigned-in browser through
// Google first, so a request that arrives here carries the gate's own `access_token` cookie. It is handed to the app in a redirect to
// its callback scheme; the app then sends it as its Cookie on every request, with build's Origin, exactly like the page.
// `state` is the app's nonce, echoed back. On iOS ASWebAuthenticationSession hands the callback only to the sheet that asked for it, so
// the plain cookie is safe there. A custom scheme is NOT private on Android (any installed app can claim `buildvoice://`), so with
// `platform=android` the cookie never travels in the clear: a confirmation page first, then the value encrypted to the app's ephemeral
// key (lib/app-login.mjs, docs/features/network-and-signin.md). Without `platform` this is byte-for-byte what iOS always got.
import { PUBLIC_ORIGIN, HOST_LABEL } from '../lib/site.mjs';
import path from 'node:path';
import fs from 'node:fs/promises';
import { json, file, HttpError } from '../lib/http.mjs';
import { LoginTokens, parseKey, encryptCookie, confirmPage, donePage, PAGE_HEADERS } from '../lib/app-login.mjs';
import { DEVICE_COOKIE } from '../lib/devices.mjs';

// the gate's token cookie goes by several names depending on the caddy-security version; the app sends it back under the same one
export function gateCookie(req) {
	const jar = String(req.headers.cookie || '').split(';').map((c) => c.trim()).filter(Boolean).map((c) => { const i = c.indexOf('='); return [c.slice(0, i), c.slice(i + 1)]; });
	const hit = ['access_token', 'AUTHP_ACCESS_TOKEN', 'jwt_access_token'].map((n) => jar.find(([k, v]) => k === n && /^[\w-]+\.[\w-]+\.[\w-]+$/.test(v))).find(Boolean) || jar.find(([k, v]) => /token/i.test(k) && /^[\w-]+\.[\w-]+\.[\w-]+$/.test(v));
	return { hit, jar };
}
const cleanState = (v) => String(v || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);

// What a native app (iOS, Android) asks first when the user types a server address (Ben, 2026-12-14: both apps connect to an
// endpoint the user sets). No secrets, no cookie needed, and open while the passkey lock is on (server.mjs OPEN_WHILE_LOCKED), so
// the app can tell "this is a build server" from "something else" and say why it cannot get in. Behind a sign-in gate (the Pi's
// Google login) a request without its cookie never gets here: the app sees the gate's redirect and starts the Google sign-in.
// Contract: docs/features/native-apps-server.md. Bump `api` only for a change an app must know about.
export const APP_API = 1;
export const appInfo = ({ locked }) => ({ app: 'build', api: APP_API, origin: PUBLIC_ORIGIN, name: HOST_LABEL, locked: Boolean(locked), login: '/api/app/login', callback: 'buildvoice' });
// The same probe on the remote listener (remote access, docs/features/remote-access.md): no gate, no passkey lock; a device pairs with a
// code from the PC. `origin` is the address the app asked (PUBLIC_ORIGIN is usually localhost there), `auth: 'pair'` says how to get in,
// `paired` whether this request carried a valid device cookie. Build's own port answers exactly as before (appInfo). `name` (HOST_LABEL)
// only to a paired device: anyone on the network may ask this, and the PC's name is not theirs to learn (security review, 2026-12-15).
export const remoteAppInfo = ({ origin, paired }) => ({ app: 'build', api: APP_API, origin, ...(paired ? { name: HOST_LABEL } : {}), locked: false, login: '/pair/',
	callback: 'buildvoice', auth: 'pair', paired: Boolean(paired), pair: { page: '/pair/', api: '/api/devices/pair', cookie: DEVICE_COOKIE, codeLength: 8 } });

// The Mac app's update feed (apps/macos, docs/features/macos-app.md; Ben, 2026-12-17: a notarised DMG + Sparkle): Sparkle asks
// <server>/app/mac/appcast.xml and downloads the zip it names, both with the app's sign-in cookie. The files are whatever the release
// step copied into `macDir` (DATA_DIR/mac-app); one flat folder, plain names only. Behind the same sign-in as every page.
// The Windows app's feed is the same code on `windowsDir` (DATA_DIR/windows-app), at /app/windows/: json, zip, exe, txt, md, sig.
const FILE_TYPES = { xml: 'application/xml; charset=utf-8', zip: 'application/zip', dmg: 'application/x-apple-diskimage', json: 'application/json; charset=utf-8', md: 'text/plain; charset=utf-8', txt: 'text/plain; charset=utf-8', delta: 'application/octet-stream', exe: 'application/vnd.microsoft.portable-executable', sig: 'application/octet-stream' };
const feedFile = (exts) => new RegExp(`^[A-Za-z0-9][A-Za-z0-9._-]{0,120}\\.(${exts.join('|')})$`);
const FEEDS = { mac: feedFile(['xml', 'zip', 'dmg', 'json', 'md', 'txt', 'delta']), windows: feedFile(['json', 'zip', 'exe', 'txt', 'md', 'sig']) };
// GET /app/<kind>/<name> from dir: a plain file only (never a symlink), no way out of the folder, archives as attachments
async function serveFeed(kind, dir, { res, params }) {
	if (!dir || !FEEDS[kind].test(params.name) || params.name.includes('..')) throw new HttpError(404, 'not found');
	const ext = params.name.split('.').pop(), abs = path.join(dir, params.name);
	if ((await fs.lstat(abs).catch(() => null))?.isFile() !== true) throw new HttpError(404, 'not found');
	return file(res, abs, { 'content-type': FILE_TYPES[ext], 'cache-control': 'no-cache', ...(['dmg', 'zip', 'exe'].includes(ext) ? { 'content-disposition': `attachment; filename="${params.name}"` } : {}) });
}

export function appRoutes({ auth, tokens = new LoginTokens(), self = null, feeds = {}, macDir = feeds.mac || null, windowsDir = feeds.windows || null } = {}) {
	return [
		['GET', '/app/mac/:name', (c) => serveFeed('mac', macDir, c)],
		['GET', '/app/windows/:name', (c) => serveFeed('windows', windowsDir, c)],
		[['GET', 'HEAD'], '/api/app/info', ({ req, res, who }) => json(res, 200, who?.remote && self ? remoteAppInfo({ origin: self(req, who), paired: who.device }) : appInfo({ locked: auth?.locked }))],
		['GET', '/api/app/login', ({ req, res, url }) => {
			const { hit, jar } = gateCookie(req);
			const state = cleanState(url.searchParams.get('state'));
			if (!hit || !state) {
				res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
				// names only, never values: enough to see what the gate passes on
				return res.end(hit ? 'state required\n' : `No sign-in reached build. Open ${PUBLIC_ORIGIN} in Safari, sign in, then try again.\n\n(cookies that reached build: ${jar.map(([k]) => k.replace(/[^\w.-]/g, '?').slice(0, 40)).join(', ') || 'none'})\n`);
			}
			const platform = url.searchParams.get('platform');
			if (platform === 'android' || platform === 'windows') { // the Android and Windows flow (a PC's custom scheme is no more private): a page to confirm on, the cookie encrypted to the app's key
				const key = parseKey(url.searchParams.get('key'));
				if (!key) { res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }); return res.end('key required: the app\u2019s ephemeral P-256 public key, base64url of 65 bytes\n'); }
				const k = key.toString('base64url');
				res.writeHead(200, PAGE_HEADERS); return res.end(confirmPage({ state, key: k, token: tokens.issue(state, k), host: HOST_LABEL, platform }));
			}
			// the plain-token path is for iOS only: a custom scheme is public on Android, and an Android app that claimed buildvoice:// could open this
			// without `platform` and read the cookie. The sign-in sheet on iOS never sends an Android User-Agent. (A UA check is a mitigation, not a proof.)
			if (/Android/i.test(String(req.headers['user-agent'] || ''))) { res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }); return res.end('On Android, sign in with platform=android and an ephemeral key (docs/features/network-and-signin.md); the plain-token sign-in is for iOS.\n'); }
			res.writeHead(302, { location: `buildvoice://auth?state=${state}&name=${encodeURIComponent(hit[0])}&token=${encodeURIComponent(hit[1])}`, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
			return res.end();
		}],
		// the confirmation page's form: same origin, a one-time token bound to state and key; Continue -> the encrypted hand-over, Cancel -> nothing
		['POST', '/api/app/login/confirm', async ({ req, res }) => {
			const site = req.headers['sec-fetch-site'], origin = req.headers.origin, host = req.headers['x-forwarded-host'] || req.headers.host;
			let originOk = false; try { originOk = Boolean(origin) && (origin === PUBLIC_ORIGIN || new URL(origin).host === host); } catch {}
			if ((site ? site !== 'same-origin' : !originOk) || (origin && !originOk)) throw new HttpError(403, 'cross-site request refused');
			if (!/^application\/x-www-form-urlencoded/.test(req.headers['content-type'] || '')) throw new HttpError(415, 'form only');
			const chunks = []; let size = 0; for await (const c of req) { size += c.length; if (size > 4096) throw new HttpError(413, 'too large'); chunks.push(c); }
			const f = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
			const state = cleanState(f.get('state')), key = parseKey(f.get('key'));
			if (!state || !key) throw new HttpError(400, 'state and key required');
			if (!tokens.consume(f.get('token'), state, key.toString('base64url'))) throw new HttpError(403, 'this sign-in request expired or was already used: start again from the app');
			if (f.get('cancel')) { res.writeHead(200, PAGE_HEADERS); return res.end(donePage('Cancelled')); }
			const { hit } = gateCookie(req);
			if (!hit) throw new HttpError(400, 'no sign-in reached build');
			res.writeHead(302, { location: `buildvoice://auth?state=${state}&name=${encodeURIComponent(hit[0])}&enc=${await encryptCookie(hit[1], state, key)}`, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
			return res.end();
		}],
	];
}
