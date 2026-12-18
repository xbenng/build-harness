// Signing Claude Code back in: the signed-out card, the sign-in sheet, and the spare login and API key sheets (Ben, 2026-11-16 onward;
// lib/login.mjs, lib/spares.mjs). Moved verbatim out of app.js (Stage 5 of the architecture roadmap, 2026-11-27) like settings.js: pure
// helpers come from core.js, the app-level pieces it needs are handed in by app.js (ctx), and it hands back what app.js and settings.js call.
// `sheetOwner` is the sheet framework's state (js/sheets.js, SH.owner), so it is read through `app`, never copied.
import { h, api, toast, fail } from '/js/core.js';

// When each profile's sign-in ends (Ben, 2026-12-11; lib/login-expiry.mjs): the line and Renew button in App Settings (settings.js), and the push's
// `#/signin/<profile>` link (app.js routeTo). The server only knows a window: the CLI warns of a 3-day window and `loginExpiresAt` may be either
// end of it, so the line says "ends X at the latest, possibly from X-3 days" and never claims the earlier date is certain.
const DAY = 86_400_000, WINDOW = 3 * DAY, SOON_DAYS = 7;
const dayName = (ms) => new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const inDays = (ms, now) => Math.max(0, Math.ceil((ms - now) / DAY));
// info: { expiresAt (ms) | null }. The sentence for the profile's row, or '' when nothing is known (a token login).
export function expiryNote(info, now = Date.now()) {
	const at = info?.expiresAt; if (!at) return '';
	if (now >= at) return `sign-in expired ${dayName(at)}`;
	const from = at - WINDOW;
	if (now >= from) return `sign-in ends any time now, by ${dayName(at)} at the latest`;
	return `sign-in ends ${dayName(at)} at the latest, possibly from ${dayName(from)} (in ${inDays(from, now)} to ${inDays(at, now)} days)`;
}
// within a week of the earliest end (or past it): the Renew button becomes the primary one
export const expirySoon = (info, now = Date.now()) => Boolean(info?.expiresAt) && info.expiresAt - WINDOW - now <= SOON_DAYS * DAY;
export function initSignin(ctx) {
const { app, S, $app, append, closeLive, closeGroup, openSheet, closeSheet } = ctx;
/* ---------- signing Claude Code back in ----------
   When the box's Claude login runs out, Claude Code answers "Login expired · Please run /login" and
   /login is a terminal screen (Sean had to SSH in from a laptop on 2026-10-01). The server runs
   `claude auth login` instead (lib/login.mjs): it hands over a claude.com link, that page ends on a
   code, and the code comes back through here. */
function loginCard() {
	closeLive(); closeGroup();
	// a chat on another machine (docs/dev/remote-machines.md): it is that machine's login, signed in through its agent (js/machines.js)
	const far = S.status?.machine ? { id: S.status.machine, name: S.status.machineName || S.status.machine } : null;
	const go = far ? () => import('/js/machines.js').then((m) => m.initMachines({ openSheet, closeSheet }).signIn(far), fail) : signInSheet;
	append(h('div', { class: 'card needs-login' }, h('div', { class: 'ct' }, 'Claude was signed out'), h('div', { class: 'why' }, far ? `No reply to this message: the Claude login on ${far.name} had expired.` : 'No reply to this message: the Claude login on the server had expired.'), h('div', { class: 'row' }, h('button', { class: 'btn go', type: 'button', onclick: go }, 'Sign in'))));
}
// Adding an API key as the last spare (Ben, 2026-11-18): a name and the key; the server checks it with a free call
function apiKeySheet(after) {
	const name = h('input', { class: 'field', type: 'text', placeholder: 'a name, e.g. api', value: 'api', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', 'aria-label': 'API key name' });
	const key = h('input', { class: 'field', type: 'password', placeholder: 'sk-ant-…', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', 'aria-label': 'Anthropic API key' });
	const go = h('button', { class: 'btn go', type: 'button' }, 'Add');
	const send = async () => { go.disabled = true; go.textContent = 'Checking…'; try { const v = await api('POST', '/api/spares/key', { name: name.value.trim().toLowerCase(), key: key.value.trim() }); closeSheet(); toast(v.checked ? `API key "${v.name}" added.` : `API key "${v.name}" added (Anthropic could not be reached to check it).`); after?.(v); } catch (e) { fail(e); go.disabled = false; go.textContent = 'Add'; } };
	go.addEventListener('click', send); key.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); send(); } });
	openSheet(h('div', null, h('h2', null, 'Add an API key'),
		h('div', { class: 'sub mb-2' }, 'An Anthropic API key from console.anthropic.com. It pays only after the chat\'s own login and every spare login are at their limits, billed per token with no cap (build shows what it has spent). Same tools and folder; claude.ai connectors are off while it pays.'),
		name, key, h('div', { class: 'row' }, go, h('button', { class: 'btn', type: 'button', onclick: closeSheet }, 'Cancel'))));
	setTimeout(() => key.focus(), 0);
}

// Adding a spare login: a name, then `claude setup-token`'s sign-in (link, approve, paste the code), driven by the server
async function spareSheet(after) {
	const box = h('div', { id: 'spare-signin' });
	openSheet(h('div', null, h('h2', null, 'Add a spare login'), box), 'spare');
	const open = () => app.sheetOwner === 'spare' && box.isConnected;
	const show = (...kids) => box.replaceChildren(h('div', null, kids));
	const bad = (text) => (text ? h('div', { class: 'note bad ta-l' }, text) : null);
	const ask = (problem) => {
		const name = h('input', { class: 'field', type: 'text', placeholder: 'a name, e.g. max2', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', 'aria-label': 'Spare login name' });
		const next = () => begin(name.value.trim().toLowerCase());
		name.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); next(); } });
		show(bad(problem), h('div', { class: 'sub mb-2' }, 'Another Claude account with its own plan. You sign in to it once; build keeps a token that only runs the model (made with claude setup-token, good for a year) and uses it when a chat\'s own login runs out. Sign in with the account that should pay, not your personal or work one.'),
			name, h('div', { class: 'row' }, h('button', { class: 'btn go', type: 'button', onclick: next }, 'Next'), h('button', { class: 'btn', type: 'button', onclick: closeSheet }, 'Cancel')));
		setTimeout(() => name.focus(), 0);
	};
	const begin = async (nm, problem) => {
		show(bad(problem), h('div', { class: 'sub' }, 'Getting a sign-in link…'));
		let url; try { url = (await api('POST', '/api/spares/start', { name: nm, again: Boolean(problem) })).url; } catch (e) { if (open()) ask(e.message); return; }
		if (!open()) { api('POST', '/api/spares/cancel', { name: nm }).catch(() => {}); return; }
		const code = h('input', { class: 'field', type: 'text', placeholder: 'Paste the code here', autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false', 'aria-label': 'Code from the sign-in page' });
		const go = h('button', { class: 'btn go', type: 'button', disabled: true }, 'Finish');
		code.addEventListener('input', () => { go.disabled = !code.value.trim(); });
		go.addEventListener('click', async () => {
			go.disabled = true; code.disabled = true; go.textContent = 'Signing in…';
			try { const v = await api('POST', '/api/spares/code', { name: nm, code: code.value }); if (open()) closeSheet(); toast(`Spare login "${nm}" added.`); after?.(v); }
			catch (e) { if (open()) begin(nm, e.message); else fail(e); }
		});
		show(bad(problem),
			h('div', { class: 'sub signin-step' }, h('b', null, '1. '), `Open Claude's sign-in page, sign in with the account for "${nm}" and approve. It ends on a code.`),
			h('div', { class: 'row' }, h('a', { class: 'btn go', href: url, target: '_blank', rel: 'noopener noreferrer' }, 'Open the sign-in page'), h('button', { class: 'btn', type: 'button', onclick: (e) => { navigator.clipboard?.writeText(url); e.target.textContent = 'Copied'; setTimeout(() => (e.target.textContent = 'Copy the link'), 1500); } }, 'Copy the link')),
			h('div', { class: 'sub signin-step' }, h('b', null, '2. '), 'Copy the code, come back here and paste it.'),
			code, h('div', { class: 'row' }, go),
			h('div', { class: 'sub mt-3' }, 'If the browser is already signed in to claude.ai as someone else, sign out there first or open the link in a private window. The link works for 10 minutes.'));
	};
	ask();
}

async function signInSheet(account = S.status?.account || S.defaultAccount) {
	if (typeof account !== 'string') account = S.status?.account || S.defaultAccount; // a click passes an event
	$app.classList.remove('drawer-open');
	const box = h('div', { id: 'signin' });
	openSheet(h('div', null, h('h2', null, S.accounts.length > 1 ? `Sign in to Claude: ${account}` : 'Sign in to Claude'), box), 'signin');
	const open = () => app.sheetOwner === 'signin' && box.isConnected;
	const show = (...kids) => box.replaceChildren(h('div', null, kids)); // through h(): replaceChildren would print a null
	const bad = (text) => (text ? h('div', { class: 'note bad ta-l' }, text) : null);
	const begin = async (problem) => {
		show(bad(problem), h('div', { class: 'sub' }, 'Getting a sign-in link…'));
		let url; try { url = (await api('POST', '/api/claude-login/start', { account })).url; } catch (e) { if (open()) show(bad(e.message), h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', onclick: () => begin() }, 'Try again'))); return; }
		if (!open()) return;
		const code = h('input', { class: 'field', type: 'text', placeholder: 'Paste the code here', autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false', 'aria-label': 'Code from the sign-in page' });
		const go = h('button', { class: 'btn go', type: 'button', disabled: true }, 'Finish signing in');
		code.addEventListener('input', () => { go.disabled = !code.value.trim(); });
		go.addEventListener('click', async () => {
			go.disabled = true; code.disabled = true; go.textContent = 'Signing in…';
			try { const st = await api('POST', '/api/claude-login/code', { code: code.value, account }); if (open()) closeSheet(); toast(`Signed in${st.email ? ` as ${st.email}` : ''}. Send your message again.`); }
			catch (e) { if (open()) begin(e.message); else fail(e); } // a refused code ends that attempt: start over with a new link
		});
		show(bad(problem),
			h('div', { class: 'sub signin-step' }, h('b', null, '1. '), 'Open Claude\'s sign-in page and approve. It ends on a code.'),
			h('div', { class: 'row' }, h('a', { class: 'btn go', href: url, target: '_blank', rel: 'noopener noreferrer' }, 'Open the sign-in page'), h('button', { class: 'btn', type: 'button', onclick: (e) => { navigator.clipboard?.writeText(url); e.target.textContent = 'Copied'; setTimeout(() => (e.target.textContent = 'Copy the link'), 1500); } }, 'Copy the link')),
			h('div', { class: 'sub signin-step' }, h('b', null, '2. '), 'Copy the code, come back here and paste it.'),
			code, h('div', { class: 'row' }, go),
			h('div', { class: 'sub mt-3' }, 'This renews the login for every chat here and for the app sidecars (bread, faunadex, legends, budget). The link works for 10 minutes; it can also be opened on another device.'));
	};
	begin();
}

// the monitor's last answer (no claude run): a map profile -> { expiresAt, ... }; empty when the server cannot say
const loadExpiry = async () => { try { const r = await api('GET', '/api/claude-login/expiry'); return new Map((r.profiles || []).map((p) => [p.account, p])); } catch { return new Map(); } };
// `#/signin/<profile>`, the link in the push: a function that opens that profile's sign-in sheet; null for any other hash. A name that is not
// a profile (when the list is known) does nothing: it must not start a sign-in for another profile.
const hashAction = (hash) => { const m = /^#\/signin\/([a-z][a-z0-9-]{1,23})$/.exec(hash || ''); return m ? () => { if (!S.accounts.length || S.accounts.includes(m[1])) signInSheet(m[1]); } : null; };

return { loginCard, apiKeySheet, spareSheet, signInSheet, LX: { load: loadExpiry, hashAction, note: expiryNote, soon: expirySoon } };
}
