// App Settings (sidebar foot gear, ⌃, , the usage panel's "Open settings", the failover link): the sheet and everything only it uses, the
// accent / profile colour / font / sidebar-mark boxes, public links, the system prompt segments (PK), Tools & connectors (TS), and the plan
// usage and host meters at the foot of the sidebar. Moved verbatim out of app.js (Stage 5 of the architecture roadmap, 2026-11-26) like
// board.js and jobs.js: pure helpers come from core.js, the app-level pieces it needs are handed in by app.js (ctx), and it hands back
// what app.js calls. ACCENT, FONT and ACOL are `let`s that app.js reassigns (the shared accent write, setAcctColors), so they are read and
// written through `st` (accessors defined in app.js), never copied.
import { keepAudioPref, insightsPref } from '/js/meeting-audio.js'; import { initWallPower, powerRatePref } from '/js/wallpower.js';
import { h, $, api, ago, trunc, toast, fail, lsGet, lsSet, SITE } from '/js/core.js';
import { MSG_STYLES, setMsgStyle, TEXT_SIZES, setTextSize } from '/js/theme.js';
import { askConfirm } from '/js/confirm.js'; import { enablePush as signUp, pushSub, swReady, canPush, LEVEL_NAMES, LEVEL_DESC, nativePushBox, pushTestBox, pushLogBox, isAndroid, isMacApp, isWinApp } from '/js/notices.js';
import { settingsGroups } from '/js/settings-groups.js';
import { sharedPromptBox } from '/js/settings-prompts.js'; import { notesBox } from '/js/settings-notes.js'; import { icon } from '/js/icons.js'; import { newFolderPref } from '/js/folder-pick.js'; import { apiPolicy } from '/js/apicost.js';
const appName = () => (isAndroid() ? 'Android app' : isMacApp() ? 'Mac app' : isWinApp() ? 'Windows app' : 'iPhone app'); // the Android app's shim looks like the iPhone bridge (js/notices.js)
const NATIVE_APP = Boolean(window.webkit?.messageHandlers?.build); // the native iPhone app: no Web Push, its own APNs push (js/notices.js)
export function initSettings(ctx) {
const { st, S, $app, wide, fine, WA, POPOUT, APPWIN, NATIVE, NV, MIC_SENS, CTRL, TAB, RS, RD, LM, ACCENTS, setFont, pickAccent, acctTag, setAcctColors, setHideScratch, setShowJobs, lmSet, popWindow, reloadApp, showLock, deviceName,
	readStop, apiKeySheet, spareSheet, signInSheet, LX, pickedModel, loadSessions, nativePost, openSheet, closeSheet, radioList, optBtn, keyList, go, keysSheet, vizBgBox, restartLoad, wnSettings, restartNowAsk } = ctx;
let NM_ACCT = ''; // App Settings → Model for new chats: the profile whose list is shown
function accentBox() {
	const box = h('div', { class: 'accbox', role: 'radiogroup', 'aria-label': 'Accent colour' });
	const paint = () => {
		const custom = st.ACCENT && !ACCENTS.some(([v]) => v === st.ACCENT);
		const pick = h('input', { type: 'color', class: 'accpick', value: st.ACCENT || '#8286ff', 'aria-label': 'Any colour', title: 'Any colour' });
		pick.addEventListener('input', () => { st.ACCENT = pickAccent(pick.value); for (const b of box.querySelectorAll('.accsw')) { b.classList.remove('on'); b.setAttribute('aria-checked', 'false'); } pick.classList.add('on'); });
		box.replaceChildren(...ACCENTS.map(([v, name]) => h('button', { class: 'accsw' + (st.ACCENT === v ? ' on' : ''), type: 'button', role: 'radio', 'aria-checked': String(st.ACCENT === v), title: name, 'aria-label': name, style: `--sw:${v || '#8286ff'}`, onclick: () => { st.ACCENT = pickAccent(v); paint(); } })), pick);
		if (custom) pick.classList.add('on');
	};
	paint(); return box;
}
// one row per profile: its tag as it will look, the swatches (the first is "the accent", no colour of its own) and any colour
function acctColorBox() {
	const box = h('div', { class: 'acolbox' });
	const pick = (a, v) => { const m = { ...st.ACOL }; if (v) m[a] = v; else delete m[a]; setAcctColors(m); paint(); api('PUT', '/api/prefs', { acctColor: { account: a, color: v }, tab: TAB }).catch(fail); };
	const paint = () => box.replaceChildren(...S.accounts.map((a) => {
		const cur = st.ACOL[a] || '', custom = cur && !ACCENTS.some(([v]) => v === cur);
		const any = h('input', { type: 'color', class: 'accpick' + (custom ? ' on' : ''), value: cur || '#8286ff', 'aria-label': `Any colour for ${a}`, title: 'Any colour' });
		any.addEventListener('change', () => pick(a, any.value.toLowerCase()));
		return h('div', { class: 'acolrow' }, acctTag(a),
			h('div', { class: 'accbox sm', role: 'radiogroup', 'aria-label': `Colour for ${a}` }, ...ACCENTS.map(([v, name]) => h('button', { class: 'accsw' + (cur === v ? ' on' : ''), type: 'button', role: 'radio', 'aria-checked': String(cur === v), title: v ? name : 'Accent colour', 'aria-label': v ? name : 'Accent colour', style: `--sw:${v || 'var(--accent-base)'}`, onclick: () => pick(a, v) })), any));
	}));
	paint(); return box;
}
function textSizeBox() { // the whole page larger or smaller (theme.js setTextSize): for a high-density screen at a "more space" setting
	let cur = Number(localStorage.getItem('textSize')) || 100;
	const row = h('div', { class: 'msgstyle', role: 'radiogroup', 'aria-label': 'Text size' });
	const paint = () => row.replaceChildren(...TEXT_SIZES.map((p) => h('button', { type: 'button', role: 'radio', 'aria-checked': String(p === cur), class: 'btn btn-chip' + (p === cur ? ' on' : ''), onclick: () => { cur = setTextSize(p); paint(); } }, `${p}%`)));
	paint(); return h('div', null, row, h('div', { class: 'sub' }, 'Scales the whole page. Desktops, the terminal and the map behind chats keep their own size.'));
}
function fontBox() {
	const note = h('div', { class: 'fontnote' }, st.FONT ? `Using ${st.FONT.family}.` : 'Using the theme\u2019s own font.');
	const inp = h('input', { class: 'field', type: 'text', placeholder: 'Google Fonts link or family name, e.g. Outfit', 'aria-label': 'Google Fonts link or family name', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', enterkeyhint: 'go' });
	const apply = async () => {
		const link = inp.value.trim(); if (!link) return;
		note.textContent = 'Fetching the font\u2026'; go.disabled = true;
		try { st.FONT = setFont(await api('POST', '/api/font', { link })); note.textContent = `Using ${st.FONT.family}.`; inp.value = ''; }
		catch (e) { note.textContent = e.message || 'That did not work.'; }
		go.disabled = false;
	};
	inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); apply(); } });
	const go = h('button', { class: 'btn sm', type: 'button', onclick: apply }, 'Use');
	const reset = h('button', { class: 'btn sm', type: 'button', onclick: () => { st.FONT = setFont(null); note.textContent = 'Using the theme\u2019s own font.'; } }, 'Reset');
	return h('div', { class: 'fontbox' }, h('div', { class: 'fontrow' }, inp, go, reset), note, h('div', { class: 'fontnote' }, h('a', { href: 'https://fonts.google.com/', target: '_blank', rel: 'noopener' }, 'Browse fonts.google.com'), ', open a font and paste its address here.'));
}
// App Settings: the switch for all of them, and every shared chat with its own Stop
function sharePrefs() {
	const box = h('div', { id: 'share-settings' }, h('div', { class: 'sub' }, 'Checking…'));
	const paint = (r) => {
		const set = (on) => api('PUT', '/api/share', { enabled: on }).then((x) => { toast(on ? 'Public links are on.' : 'Public links are off. No shared chat opens now.'); paint(x); }, fail);
		box.replaceChildren(
			radioList('Public links', [
				{ value: false, name: 'Off', desc: 'No public link opens from the internet: chats, replies and files. Links are kept and work again when you turn this back on.', on: !r.enabled },
				{ value: true, name: 'On', desc: 'Each chat you shared (its settings → Public link) opens read-only, live, for anyone with its link.', on: r.enabled }], (it) => { if (it.value !== r.enabled) set(it.value); }),
			r.links.length ? h('div', { class: 'sharelist' }, r.links.map((l) => h('div', { class: 'opt' },
				h('span', { class: 'ol' }, h('b', null, l.title || l.id.slice(0, 8)), h('span', null, `Shared ${new Date(l.at).toLocaleDateString()}`)),
				h('button', { class: 'pill-btn', type: 'button', onclick: () => navigator.clipboard?.writeText(l.url).then(() => toast('Link copied.'), () => toast(l.url)) }, 'Copy'),
				h('button', { class: 'pill-btn', type: 'button', onclick: () => { closeSheet(); go(`#/s/${l.id}`); } }, 'Open'),
				h('button', { class: 'pill-btn', type: 'button', onclick: () => api('POST', `/api/sessions/${l.id}/share`, { on: false }).then(() => { toast('Stopped sharing that chat.'); api('GET', '/api/share').then(paint); }, fail) }, 'Stop')))) : h('div', { class: 'sub' }, 'No chat is shared. Share one from its settings (tap its title).'));
	};
	api('GET', '/api/share').then(paint, (e) => box.replaceChildren(h('div', { class: 'sub' }, `Could not check: ${e.message}`)));
	// replies and files shared on their own (js/share-sheet.js; Ben, 2026-12-10): the same switch closes them
	const items = h('div', { class: 'siall' }, h('h4', null, 'Replies and files'));
	import('/js/share-sheet.js').then((m) => items.append(m.itemLinksList({ open: (l) => { closeSheet(); go(`#/s/${l.session}`); } })), () => {});
	return [box, items];
}
// App-wide settings (as opposed to the per-session sheet behind the chat title)
/* weekly plan usage at the foot of the sidebar (Ben, 2026-11-16): one thin line per account from /api/usage (Claude Code's own numbers, no tokens
   spent). Live since 2026-12-19 ("it doesn't update when the limit is hit"): the server pushes each profile's rows over the feed ({t:'usage'},
   usageIn) when a chat's rate_limit_event moves them (lib/usage-live.mjs); the page asks every 10 min, every 2 min while a row is at 90 % or
   more, 5 s after a full window resets, and on return to the tab; a failed ask keeps the rows whose window has not rolled over. */
const U = { rows: {}, at: 0, timer: 0, dueAt: 0, due: false }, unrolled = (a) => (U.rows[a] || []).filter((r) => !(r.resetsAt <= Date.now()));
async function paintUsage() {
	if (!S.accounts.length) { setTimeout(paintUsage, 2000); return; } // the account list loads with the sessions
	U.at = Date.now(); U.due = false; clearTimeout(U.timer); U.timer = 0; // this is the ask that was due: the next is set from what it finds
	await Promise.all(S.accounts.map((a) => api('GET', `/api/usage?account=${encodeURIComponent(a)}`).then((u) => { U.rows[a] = u?.rows?.length ? u.rows : unrolled(a); }, () => { U.rows[a] = unrolled(a); }))); // side by side
	return drawUsage();
}
function usageIn(ev) { // a pushed frame's rows by label over those shown (one built from the event alone has no per-model rows); nothing new, no redraw
	if (!ev?.account || !Array.isArray(ev.rows) || !ev.rows.length) return; const old = U.rows[ev.account] || [], rows = [...ev.rows, ...old.filter((r) => !ev.rows.some((x) => x.label === r.label))];
	if (JSON.stringify(rows) !== JSON.stringify(old)) { U.rows[ev.account] = rows; drawUsage(); }
}
function usageNext() { // the next ask: only ever brought forward, so pushes (each redraws) never put off the 10-minute one; hidden: asked on return
	const now = Date.now(), rows = Object.values(U.rows).flat();
	const wait = Math.max(15_000, Math.min(10 * 60_000, ...rows.filter((r) => r.percent >= 90).map(() => 2 * 60_000), ...rows.filter((r) => r.percent >= 100 && r.resetsAt > now).map((r) => r.resetsAt - now + 5_000)));
	if (U.timer && U.dueAt <= now + wait) return;
	clearTimeout(U.timer); U.dueAt = now + wait; U.timer = setTimeout(() => { U.timer = 0; if (document.hidden) U.due = true; else paintUsage(); }, wait);
}
async function drawUsage() { try { await drawRows(); } finally { usageNext(); } } // a draw that throws never stops the asking
async function drawRows() {
	const box = $('usage');
	const short = (ts) => { if (!ts) return ''; const d = new Date(ts), days = (d - Date.now()) / 864e5; const t = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }); return days < 1 && d.toDateString() === new Date().toDateString() ? t : `${d.toLocaleDateString(undefined, { weekday: 'short' })} ${t}`; };
	const lines = [], details = [], named = [], P = await paceMod();
	const when = (ts) => ts ? new Date(ts).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : '';
	for (const a of S.accounts) {
		const u = { rows: U.rows[a] || [] };
		// the line shows the limit furthest beyond its pace (js/usage-pace.js focusRow, Ben 2026-12-15), else the week as before
		const week = P ? P.focusRow(u.rows || []) : u.rows?.find((r) => /all models/i.test(r.label)) || u.rows?.find((r) => /week/i.test(r.label));
		if (!week) continue;
		const lvl = rowLvl(week, P), lname = P ? P.lineLabel(week.label) : 'Week';
		named.push(`${S.accounts.length > 1 ? a + ' ' : ''}${lname} ${week.percent}%`);
		// the full rows in a panel shown on hover / focus (the native title tooltip was slow and missing in Safari, Ben 2026-11-16)
		details.push(h('div', { class: 'ugroup' }, S.accounts.length > 1 ? h('div', { class: 'uacct' }, a) : null, u.rows.map((r) => h('div', { class: 'urow' + rowLvl(r, P), ...paceData(r, a) },
			h('div', { class: 'utext' }, h('span', null, r.label.replace(/^Current /, '')), h('span', null, `${r.percent}%`)),
			paceBar('ubar', r, P),
			r.resetsAt ? h('div', { class: 'ureset' }, `resets ${when(r.resetsAt)}`) : null))));
		lines.push(h('div', { class: 'uline' + lvl, ...paceData(week, a, 'line') },
			h('div', { class: 'utext' }, h('span', null, (S.accounts.length > 1 ? a + ' · ' : '') + lname), h('span', null, `${week.percent}%${week.resetsAt ? ' · resets ' + short(week.resetsAt) : ''}`)),
			paceBar('ubar', week, P)));
	}
	box.setAttribute('aria-label', named.length ? `Plan usage: ${named.join(', ')}` : 'Plan usage');
	box.replaceChildren(...lines, details.length ? h('div', { class: 'udetail', role: 'dialog', 'aria-label': 'Plan usage' }, details, h('span', { class: 'usettings', role: 'link' }, 'Open settings')) : null); box.hidden = !lines.length;
	document.dispatchEvent(new CustomEvent('usagepaint')); // js/usage-pace.js puts a shown tick back on the redrawn row
}
/* the pace tick and pace colours (js/usage-pace.js, Ben 2026-12-10 / 12-11): each usage row carries its numbers, its bar sits in a .upace box
   (the tick goes there on hover), and its fill is coloured by how far use runs ahead of the time gone (heatOf). The module loads when the bars
   are first drawn (about 1.5 s after boot, outside the boot path); without it (a failed load) the bars draw as before. */
let paceP = null;
const paceMod = () => {
	paceP ||= import('/js/usage-pace.js').then((m) => { try { m.initUsagePace({ refresh: paintUsage }); return m; } catch { return null; } }, () => { paceP = null; return null; });
	return Promise.race([paceP, new Promise((r) => setTimeout(r, 800, null))]); // a slow load never holds the bars back: they draw plain, the next redraw colours them
};
function paceData(r, account, where = 'row') {
	return { 'data-pace': '', 'data-key': `${account}|${where}|${r.label}`, 'data-label': r.label, 'data-pct': String(r.percent), 'data-reset': r.resetsAt ? String(r.resetsAt) : '', 'data-win': r.windowMs ? String(r.windowMs) : '', 'data-acct': S.accounts.length > 1 ? account : '' };
}
// text colour of a row: from its pace when known (orange band amber, red band red; own classes, so the old fills never cover the blend),
// else the old level rule (75 / 90 %)
const rowLvl = (r, P) => { const t = P?.textLevel(P.heatOf(r).level); return t != null ? (t ? ` ht-${t}` : '') : r.percent >= 90 ? ' bad' : r.percent >= 75 ? ' warn' : ''; };
function paceBar(cls, r, P) {
	const ht = P?.heatOf(r), pct = Math.min(100, r.percent), at = P?.tickOf(r);
	return h('div', { class: 'upace' + (ht ? ` heat-${ht.level}` : '') }, h('div', { class: cls },
		h('i', { class: ht?.color ? 'heat' : null, style: `width:${pct}%${ht?.color ? `;--heat:${ht.color}` : ''}` }),
		ht?.over ? h('b', { class: 'pover', 'aria-hidden': 'true', style: `left:${ht.over.left}%;width:${ht.over.width}%` }) : null), at != null ? h('span', { class: 'ptick', 'aria-hidden': 'true', style: `left:${at}%` }) : null); // + the pace tick on every bar (Ben 2026-12-23)
}
// the detail pane opens on a click or tap only (Ben, 2026-11-16: on hover "it gets in the way too often"); a click outside, Esc
// or a second click closes it, and "Open settings" inside it goes where a click used to
const usageOpen = (on) => { const u = $('usage'); u.classList.toggle('open', on); u.setAttribute('aria-expanded', String(on)); };
$('usage').addEventListener('click', (e) => { if (e.target.closest('.usettings')) { usageOpen(false); return appSettingsSheet(); } if (e.target.closest('.udetail')) return; usageOpen(!$('usage').classList.contains('open')); });
document.addEventListener('click', (e) => { if (!e.target.closest?.('#usage')) usageOpen(false); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('usage').classList.contains('open')) usageOpen(false); });
setTimeout(paintUsage, 1500);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && (U.due || Date.now() - U.at > 60_000)) paintUsage(); });
/* host meters next to the plan usage (Ben, 2026-11-17: "put a ram and cpu and gpu bar adjacent to the usage. clicking it
   should open hostmon"): GET /api/host every 3 s, only while the tab is visible AND the sidebar is on screen, because the GPU
   figure comes from hostmon's feed and asking keeps its collectors running (lib/hoststats.mjs). A click opens hostmon. */
const GiB = (b) => b == null ? '?' : b < 2 ** 30 ? `${Math.round(b / 2 ** 20)} MiB` : `${(b / 2 ** 30).toFixed(b >= 10 * 2 ** 30 ? 0 : 1)} GiB`;
function hostMeter(label, pct, tip) {
	const lvl = pct == null ? ' none' : pct >= 90 ? ' bad' : pct >= 75 ? ' warn' : '';
	return h('div', { class: 'hm' + lvl, title: tip },
		h('div', { class: 'utext' }, h('span', null, label), h('span', null, pct == null ? '–' : `${pct}%`)),
		h('div', { class: 'ubar' }, h('i', { style: `width:${Math.min(100, pct || 0)}%` })));
}
const WP = initWallPower({ box: $('hostbar'), openSettings: () => { SQ = 'electricity price'; appSettingsSheet({ again: true }); } }); // wall power beside the meters (js/wallpower.js); its price link opens Settings filtered to the price
async function paintHost() {
	const box = $('hostbar');
	const shown = document.visibilityState === 'visible' && (wide.matches ? !$app.classList.contains('side-hidden') : $app.classList.contains('drawer-open'));
	if (!shown) return;
	let d; try { d = await api('GET', '/api/host'); } catch { return; }
	if (d.hostmon) box.href = d.hostmon;
	const g = d.gpu, eng = g?.engines ? Object.entries(g.engines).filter(([, v]) => v != null).map(([k, v]) => `${k} ${Math.round(v)}%`).join(', ') : '';
	const fresh = [
		hostMeter('CPU', d.cpu, d.cpuFrom === 'hostmon' ? `${SITE.hostLabel} CPU ${d.cpu}% of the host (hostmon: ${d.cpuThread}% of one thread) · inside ${SITE.hostLabel} ${d.cpuGuest}%` : `${SITE.hostLabel} CPU ${d.cpu}%${SITE.hostmon ? ` (inside ${SITE.hostLabel}; hostmon not answering)` : ''}`),
		hostMeter('RAM', d.ram?.percent, `${SITE.hostLabel} RAM ${GiB(d.ram?.used)} of ${GiB(d.ram?.total)} in use`),
		SITE.hostmon && hostMeter('GPU', g && !g.starting ? g.percent : null, g?.starting ? 'GPU: hostmon is starting its feed' : g ? `${SITE.hostLabel} GPU busiest engine ${g.percent}%${eng ? ' · ' + eng : ''}${g.vram != null ? ` · VRAM ${GiB(g.vram)} of ${GiB(g.quota)}` : ''}` : 'GPU: hostmon not answering'), WP.cell(d.power)].filter(Boolean);
	// update the drawn meters in place, so a bar glides to its new width instead of being redrawn every 3 s (the Wall cell: js/wallpower.js patches its own)
	const old = box.querySelectorAll(':scope > .hm');
	if (old.length !== fresh.length) box.replaceChildren(...fresh);
	else fresh.forEach((n, k) => { const o = old[k]; if (n.classList.contains('pw') || o.classList.contains('pw')) { if (n !== o) o.replaceWith(n); return; } o.className = n.className; o.title = n.title; o.querySelector('.utext').replaceWith(n.querySelector('.utext')); o.querySelector('.ubar i').style.width = n.querySelector('.ubar i').style.width; });
	WP.after(); box.hidden = false;
}
setTimeout(paintHost, 1200); setInterval(paintHost, 3000);
document.addEventListener('visibilitychange', paintHost);

// the sample playing from "Try it" in App Settings -> Voice
let VOICE_TRY = null;
// App Settings → Sidebar marks: which parts of a working chat's living mark are drawn (see Living marks above)
function msgStyleBox() { // your messages' look (theme.js setMsgStyle), this browser
	const cur = () => document.documentElement.dataset.msg || 'bubble';
	const box = h('div', { class: 'msgstyle', role: 'radiogroup', 'aria-label': 'Your messages' });
	const paint = () => box.replaceChildren(...MSG_STYLES.map(([v, name, about]) => h('button', { type: 'button', class: 'btn btn-chip' + (cur() === v ? ' on' : ''), role: 'radio', 'aria-checked': String(cur() === v), title: about, onclick: () => { setMsgStyle(v); paint(); } }, name)));
	paint(); return box;
}
function markFxBox() {
	const rows = [['pattern', 'Living pattern', 'The pixels breathe while it thinks, flash with each tool call, twinkle with CPU, fill with RAM and light up with progress'],
		['frame', 'Frame', 'Green progress trace, a comet whose speed is CPU (in place of the spinner), glow for RAM'],
		['orbit', 'Constellation', 'Recent tool calls as dots round the mark, grouped by kind; the files they touched further out'],
		['health', 'Stuck and thrashing cues', 'Greys and stops when nothing has happened for minutes; flickers red when calls keep failing or repeating']];
	return h('div', { class: 'markfx' }, h('div', { class: 'sub mb-2' }, 'How a working chat\'s mark in the sidebar shows what it is doing. All off = the plain mark and spinner.'),
		...rows.map(([k, name, about]) => h('label', { class: 'row gap-2 ai-s mt-2 mb-2' }, h('input', { type: 'checkbox', checked: LM.fx[k], 'data-fx': k, onchange: (e) => lmSet(k, e.target.checked) }), h('span', null, h('b', { class: 'fw-6' }, name), h('div', { class: 'sub' }, about)))));
}
// System prompt segments (Ben, 2026-11-19; lib/prompts.mjs): each kind of chat is told a list of named segments, edited here
// without a rebuild. Tabs pick the kind; under it its segments in order, each opening into an editor. Editing a segment changes
// every kind that uses it (the row says which). Chats pick a change up from their next message.
const PK = { tab: 'chat', open: new Set(), dirty: new Map() }; // dirty: unsaved edits, segment id -> {name, text}, so a repaint of the box keeps them (architecture review, 2026-11-25)
function promptsBox() {
	const box = h('div', { id: 'prompt-segs' }, h('div', { class: 'sub' }, 'Checking…'));
	const put = async (url, b, msg) => { try { const r = await api('PUT', url, b); if (msg) toast(msg); paint(r); return r; } catch (e) { fail(e); return null; } };
	const paint = (r) => {
		const segs = new Map(r.segments.map((s) => [s.id, s])), kind = r.kinds.find((k) => k.id === PK.tab) || r.kinds[0];
		const usedBy = (id) => r.kinds.filter((k) => k.segments.includes(id)).map((k) => k.name);
		const setList = (list, msg) => put('/api/prompts/kind', { kind: kind.id, segments: list }, msg);
		const tabs = h('div', { class: 'pseg-tabs', role: 'tablist' }, r.kinds.filter((k) => !k.within).map((k) => h('button', { type: 'button', role: 'tab', class: 'pseg-tab' + (k.id === kind.id ? ' on' : ''), 'aria-selected': String(k.id === kind.id), onclick: () => { PK.tab = k.id; paint(r); } }, k.name.replace(/ chats$/, ''))));
		const editor = (s, kd = kind) => {
			const dr = PK.dirty.get(s.id);
			const name = h('input', { class: 'field', value: dr?.name ?? s.name, maxlength: String(r.max.name), 'aria-label': 'Segment name' });
			const text = h('textarea', { class: 'field mono-edit', rows: 10, maxlength: String(r.max.segment), spellcheck: 'false', 'aria-label': `${s.name} text` }, dr?.text ?? s.text);
			const save = h('button', { class: 'btn go sm', type: 'button', disabled: true }, 'Save');
			const dirty = () => { save.disabled = name.value.trim() === s.name && text.value.trim() === s.text.trim(); if (save.disabled) PK.dirty.delete(s.id); else PK.dirty.set(s.id, { name: name.value, text: text.value }); };
			if (dr) dirty();
			name.addEventListener('input', dirty); text.addEventListener('input', dirty);
			const go = async () => { save.disabled = true; PK.dirty.delete(s.id); if (!(await put('/api/prompts/segment', { id: s.id, name: name.value, text: text.value }, 'Segment saved. Chats use it from their next message.'))) dirty(); };
			save.onclick = go;
			text.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); if (!save.disabled) go(); } });
			const others = usedBy(s.id).filter((n) => n !== kd.name);
			return h('div', { class: 'pseg-ed' },
				h('div', { class: 'namerow' }, name),
				kd.lead ? h('div', { class: 'sub' }, `Sent as: “${kd.lead}” then this text.`) : '',
				text,
				h('div', { class: 'row mt-1 fwrap gap-2' }, save,
					s.builtin ? h('button', { class: 'btn sm', type: 'button', disabled: !s.edited, title: 'Back to the text build ships with', onclick: async () => { if (await askConfirm({ title: `Reset “${s.name}”?`, body: 'Back to the text build ships with. Your edit is lost.', ok: 'Reset', danger: true })) { PK.dirty.delete(s.id); put('/api/prompts/segment', { id: s.id, reset: true }, 'Reset to the built-in text.'); } } }, 'Reset to built-in')
						: h('button', { class: 'btn sm warn', type: 'button', onclick: async () => { if (await askConfirm({ title: `Delete “${s.name}”?`, body: 'The segment is taken out of every prompt that uses it.', ok: 'Delete', danger: true })) { PK.dirty.delete(s.id); PK.open.delete(s.id); put('/api/prompts/segment', { id: s.id, remove: true }, 'Segment deleted.'); } } }, 'Delete'),
					h('span', { class: 'sub' }, `${s.text.length.toLocaleString()} characters${others.length ? ` · also in ${others.join(', ')}` : ''}${s.edited ? ' · edited' : s.builtin ? ' · built-in' : ''}`)));
		};
		const rows = kind.segments.map((id, i) => {
			const s = segs.get(id), open = PK.open.has(id);
			const move = (d) => { const l = [...kind.segments]; [l[i], l[i + d]] = [l[i + d], l[i]]; setList(l); };
			return h('div', { class: 'pseg' + (open ? ' open' : '') },
				h('div', { class: 'pseg-head' },
					h('button', { type: 'button', class: 'pseg-name', 'aria-expanded': String(open), onclick: () => { open ? PK.open.delete(id) : PK.open.add(id); paint(r); } }, h('span', { class: 'pseg-car' }, open ? '▾' : '▸'), h('b', null, s.name), h('span', { class: 'sub' }, ` ${trunc(s.text, 70)}`)),
					h('button', { class: 'pill-btn', type: 'button', title: 'Earlier', 'aria-label': `Move ${s.name} earlier`, disabled: i === 0, onclick: () => move(-1) }, icon('chevUp', 18)),
					h('button', { class: 'pill-btn', type: 'button', title: 'Later', 'aria-label': `Move ${s.name} later`, disabled: i === kind.segments.length - 1, onclick: () => move(1) }, icon('chevDown', 18)),
					h('button', { class: 'pill-btn', type: 'button', title: `Take it out of ${kind.name} (the segment is kept)`, 'aria-label': `Take ${s.name} out`, onclick: () => setList(kind.segments.filter((x) => x !== id), `Taken out of ${kind.name}.`) }, icon('close', 18))),
				open ? editor(s) : '');
		});
		// the on/off notes of conversation mode live in the Conversation tab (Ben, 2026-11-19: no more "Voice on / Voice off" tabs)
		const inner = r.kinds.filter((k) => k.within === kind.id);
		const notes = inner.length ? [h('h4', { class: 'mt-4 mb-1' }, 'Switched on or off in a running chat'),
			h('div', { class: 'sub mb-2' }, `Switched on: the chat is told “${r.onLead || ''}” then the segments above.`),
			...inner.flatMap((k) => [h('div', { class: 'sub mt-2 mb-1' }, `${k.name.replace(/^Conversation /, '').replace(/^s/, 'S')}: ${k.desc.replace(/^Sent with/, 'sent with')}`),
				...k.segments.map((id) => { const sg = segs.get(id), key = `${k.id}:${id}`, open = PK.open.has(key); return sg ? h('div', { class: 'pseg' + (open ? ' open' : '') },
					h('div', { class: 'pseg-head' }, h('button', { type: 'button', class: 'pseg-name', 'aria-expanded': String(open), onclick: () => { open ? PK.open.delete(key) : PK.open.add(key); paint(r); } }, h('span', { class: 'pseg-car' }, open ? '▾' : '▸'), h('b', null, sg.name), h('span', { class: 'sub' }, ` ${trunc(sg.text, 70)}`))),
					open ? editor(sg, k) : '') : ''; })])] : [];
		const spare = r.segments.filter((s) => !kind.segments.includes(s.id));
		const add = h('select', { class: 'field maxw-full', 'aria-label': 'Add a segment' }, h('option', { value: '' }, 'Add a segment…'), spare.map((s) => h('option', { value: s.id }, s.name)), h('option', { value: '+' }, 'New segment…'));
		add.onchange = async () => {
			const v = add.value; if (!v) return;
			if (v !== '+') { if (!(await setList([...kind.segments, v], `Added to ${kind.name}.`))) add.value = ''; return; }
			const nm = prompt('Name for the new segment'); if (!nm || !nm.trim()) { add.value = ''; return; }
			const made = await put('/api/prompts/segment', { name: nm, text: '' }); if (!made) return;
			PK.open.add(made.id); setList([...kind.segments, made.id], 'New segment added: write its text and Save.');
		};
		box.replaceChildren(tabs,
			h('div', { class: 'sub mt-2 mb-2' }, kind.desc, ' Its segments, in order, follow Claude Code\'s own prompt; a chat\'s own prompt (This chat) comes after them.'),
			...(kind.segments.length ? rows : [h('div', { class: 'sub' }, 'No segments: this kind adds nothing to Claude Code\'s own prompt.')]),
			h('div', { class: 'row mt-2 gap-2 fwrap' }, add,
				kind.edited ? h('button', { class: 'btn sm', type: 'button', onclick: () => put('/api/prompts/kind', { kind: kind.id, reset: true }, 'Back to the built-in list.') }, 'Default list') : ''),
			...notes,
			h('div', { class: 'sub mt-2' }, 'Saved at once in build\'s state (no rebuild). A chat reads its prompt when it starts; one already running starts afresh, same conversation, at its next message.'));
	};
	api('GET', '/api/prompts').then(paint, (e) => { if (e.message !== 'Locked') box.replaceChildren(h('div', { class: 'sub' }, `Could not read them (${e.message}).`)); });
	return box;
}
/* Tools & connectors: the sheet and its summary here live in js/tools-sheet.js, loaded on first use (moved 2026-12-05 when it outgrew this
   file; no boot request or bytes). toolsSoon (the feed's {t:'tools'}) does nothing until it has loaded: no sheet can be open before. */
let TSP = null; const tsMod = () => (TSP ||= import('/js/tools-sheet.js').then((m) => m.initToolsSheet({ S, st, openSheet, acctTag }), (e) => { TSP = null; throw e; }));
function toolsSoon() { TSP?.then((m) => m.toolsSoon(), () => {}); }
function updatesBox() { const box = h('div', { id: 'updates-box' }); updMod().then((m) => m.updatesSummary(box), () => {}); return box; }
function toolsSummary() {
	const box = h('div', { id: 'tools-summary' }, h('div', { class: 'sub' }, 'Checking…'));
	tsMod().then((m) => m.toolsSummary(box), (e) => box.replaceChildren(h('div', { class: 'sub' }, `Could not load it (${e.message}).`)));
	return box;
}
let MCP = null; const mcMod = () => (MCP ||= import('/js/machines.js').then((m) => m.initMachines({ openSheet, closeSheet, S }), (e) => { MCP = null; throw e; })); // Settings → Machines (remote machines): loaded on first use
let DVP = null; const dvMod = () => (DVP ||= import('/js/devices.js').then((m) => m.initDevices({ openSheet, closeSheet }), (e) => { DVP = null; throw e; })); // Settings → Phones and other devices (remote access): loaded on first use
/* Vault page (Ben, 2026-12-07; js/vault-page.js, routes/vault-page.mjs): loaded on first use, nothing at boot. */
let UPP = null; const updMod = () => (UPP ||= import('/js/updates.js').then((m) => m.initUpdates({ openSheet }), (e) => { UPP = null; throw e; })); // js/updates.js: the Updates sheet (only where an updater sidecar exists)
let VPP = null; const vpMod = () => (VPP ||= import('/js/vault-page.js').then((m) => m.initVaultPage({ openSheet, closeSheet, go, backTo: () => appSettingsSheet({ again: true }) }), (e) => { VPP = null; throw e; }));
const vaultSummary = () => h('div', null, h('div', { class: 'sub' }, 'Every secret chats can use: edit its rules, link Bitwarden items, add secrets, see who may use what, and the log. Values are never shown.'),
	h('button', { class: 'pill-btn mt-3', type: 'button', onclick: () => vpMod().then((m) => m.vaultPage(), fail) }, 'Open Vault'));
// "\u2190 Settings" at the top of a sub-sheet opened from App Settings (shared prompt, system prompts)
const backBtn = () => h('button', { class: 'pill-btn sheet-back', type: 'button', onclick: () => appSettingsSheet({ again: true }) }, '\u2190 Settings');
// the system prompt segments in a sheet of their own (also where a chat's "Edit" on its prompt lands: appSettingsSheet({ prompts: true }))
const promptsSheet = () => openSheet(h('div', { id: 'prompts-sheet' }, backBtn(), h('h2', null, 'System prompts'), promptsBox(), notesBox()));
let SQ = ''; // App Settings filter text, kept over the sheet's own repaints (a change repaints it) and cleared when it is opened afresh
async function appSettingsSheet(o) {
	if (o?.prompts) { SQ = ''; return promptsSheet(); }
	if (o?.again !== true) SQ = '';
	$app.classList.remove('drawer-open');
	let me = {}, au = { passkeys: [] }, pu = { devices: [] };
	try { [me, au, pu] = await Promise.all([api('GET', '/api/me'), api('GET', '/api/auth/state'), api('GET', '/api/push/state')]); } catch (e) { if (e.message === 'Locked') return; }
	S.hasPasskeys = au.hasPasskeys;
	const again = () => appSettingsSheet({ again: true });

	const addPasskey = async (btn) => {
		btn.disabled = true;
		try { const response = await WA.startRegistration({ optionsJSON: await api('POST', '/api/auth/register/options', {}) }); await api('POST', '/api/auth/register/verify', { response, deviceName: deviceName() }); toast('Face ID is on.'); again(); }
		catch (e) { fail(e.name === 'NotAllowedError' ? new Error('Cancelled. Nothing changed.') : e.name === 'InvalidStateError' ? new Error('This device already has a passkey for Build.') : e); btn.disabled = false; }
	};
	const faceId = [h('h3', null, 'Face ID lock'),
		au.hasPasskeys
			? [au.passkeys.map((k) => h('div', { class: 'kv' }, h('span', { class: 'ol' }, h('b', null, k.deviceName), h('span', null, `added ${ago(k.createdAt)}${k.lastUsedAt ? ` · last used ${ago(k.lastUsedAt)}` : ''}`)), h('button', { class: 'pill-btn', type: 'button', onclick: async () => { if (!(await askConfirm({ title: au.passkeys.length === 1 ? 'Remove the only passkey?' : 'Remove this passkey?', body: au.passkeys.length === 1 ? 'That turns the lock off.' : `${k.deviceName} can no longer unlock build.`, ok: 'Remove', danger: true }))) return; await api('POST', '/api/auth/remove', { id: k.id }).catch(fail); again(); } }, 'Remove'))),
				h('div', { class: 'sub mt-2 mb-3' }, 'Asks once a week on each device. Passkeys sync through iCloud Keychain, so the iPhone and the Mac can share one.'),
				h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', onclick: (e) => addPasskey(e.target) }, 'Add a passkey'), h('button', { class: 'btn', type: 'button', onclick: async () => { await api('POST', '/api/auth/lock', {}).catch(() => {}); closeSheet(); showLock(); } }, 'Lock now'))]
			: [h('div', { class: 'sub mb-3' }, 'Off: Build opens for anything on your tailnet that is on the device list. Turning it on also asks for Face ID once a week per device. Locked out: SSH in, delete app/data/auth.json and restart the service.'),
				h('div', { class: 'row' }, h('button', { class: 'btn go', type: 'button', disabled: !WA?.browserSupportsWebAuthn?.(), onclick: (e) => addPasskey(e.target) }, 'Turn on Face ID'))]];

	/* Notifications (js/notices.js, lib/notify.mjs; Ben, 2026-11-29): this device's Web Push sign-up, the level every chat follows
	   unless its bell says otherwise, quiet hours, and the devices signed up */
	const pushOk = canPush() && !NATIVE_APP && Boolean(await swReady());
	const sub = pushOk ? await pushSub() : null;
	const ns = pu.settings || { level: 'asks', quiet: null };
	const saveNs = async (b, msg) => { try { await api('POST', '/api/push/settings', b); toast(msg); again(); } catch (e) { fail(e); } };
	const qFrom = h('input', { class: 'field w-auto', type: 'time', value: ns.quiet?.from || '23:00', 'aria-label': 'Quiet from' });
	const qTo = h('input', { class: 'field w-auto', type: 'time', value: ns.quiet?.to || '07:00', 'aria-label': 'Quiet until' });
	const wnRow = h('div', { class: 'wn-row' }), wnTell = h('div', { class: 'wn-tell mt-3' }); // filled by wnSettings (js/whats-new.js) once the sheet is up
	wnSettings({ row: wnRow, tell: wnTell, radioList, closeSheet, again });
	const notifications = [h('h3', null, 'Notifications'),
		h('div', { class: 'sub mb-3' }, 'Build tells you when a chat needs you (a question, an approval, a secret form) or stops with an error, and, for chats set to Everything, when work finishes. An open page shows a toast instead; each chat’s bell can change this.'),
		NATIVE_APP ? nativePushBox(again)
			: !pushOk ? h('div', { class: 'sub' }, 'Not available in this browser window. On the iPhone: Share, then Add to Home Screen, open Build from the Home Screen, and come back to this page.')
				: sub ? h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', onclick: async () => { await api('POST', '/api/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => {}); await sub.unsubscribe().catch(() => {}); again(); } }, 'Turn off here'))
					: h('div', { class: 'row' }, h('button', { class: 'btn go', type: 'button', onclick: async (e) => { e.target.disabled = true; try { await signUp(deviceName()); toast('Notifications are on for this device.'); again(); } catch (err) { fail(err); e.target.disabled = false; } } }, 'Turn on for this device')),
		pushTestBox(),
		h('div', { class: 'sub mt-3 mb-1' }, 'Every chat, unless its bell says otherwise:'),
		['all', 'asks', 'off'].map((k) => optBtn(ns.level === k, LEVEL_NAMES[k], LEVEL_DESC[k], () => saveNs({ level: k }, `Every chat: ${LEVEL_NAMES[k]}.`))),
		h('div', { class: 'sub mt-3 mb-1' }, ns.quiet ? `Quiet hours ${ns.quiet.from} to ${ns.quiet.to}: only “needs you” is sent then.` : 'Quiet hours: off. During them only “needs you” is sent.'),
		h('div', { class: 'row ai-c gap-2 fwrap' }, qFrom, h('span', null, 'to'), qTo,
			h('button', { class: 'btn', type: 'button', onclick: () => saveNs({ quiet: { from: qFrom.value, to: qTo.value } }, 'Quiet hours saved.') }, ns.quiet ? 'Change' : 'Set'),
			ns.quiet ? h('button', { class: 'btn', type: 'button', onclick: () => saveNs({ quiet: null }, 'Quiet hours off.') }, 'Turn off') : null),
		pu.devices.length ? [h('div', { class: 'sub mt-3 mb-1' }, 'Signed up:'), pu.devices.map((d) => h('div', { class: 'kv' }, h('span', { class: 'ol' }, h('b', null, d.device || 'A device'), h('span', null, `added ${ago(d.createdAt)}${d.lastOkAt ? ` · last reached ${ago(d.lastOkAt)}` : ''}`)),
			h('button', { class: 'pill-btn', type: 'button', onclick: async () => { if (!(await askConfirm({ title: `Stop notifications to ${d.device || 'this device'}?`, ok: 'Stop', danger: true }))) return; if (sub && sub.endpoint.startsWith(d.endpoint)) await sub.unsubscribe().catch(() => {}); await api('POST', '/api/push/remove', { id: d.id }).catch(fail); again(); } }, 'Remove')))] : null, pushLogBox(pu), wnTell];

	// Who the box is signed in to Claude as. Asked after the sheet is up: the answer comes from running `claude auth status`.
	// every Claude account this box runs (Ben, 2026-11-16: "show the login for both work and personal"), and Add profile
	const account = h('div', { id: 'claude-account' }, h('div', { class: 'acct' }, h('span', { class: 'ol' }, h('b', null, 'Checking…'))));
	// the sign-in's end (js/signin.js LX, lib/login-expiry.mjs): from this status, else the monitor's last answer; Renew is the same sign-in sheet
	const acctRow = (st, cached) => { const ex = { expiresAt: st.expiresAt ?? cached?.get(st.account)?.expiresAt ?? null }, note = LX.note(ex); return h('div', { class: 'acct' },
		h('span', { class: 'ol' }, h('b', null, [S.accounts.length > 1 ? acctTag(st.account, 'margin-right:6px') : null, st.loggedIn ? st.email || 'Signed in' : 'Signed out']),
			h('span', null, st.loggedIn ? [st.plan ? `${st.plan.charAt(0).toUpperCase()}${st.plan.slice(1)} plan · ` : '', note || 'renew it here if chats say the login expired'] : 'no chat on this account can reply until you sign in')),
		h('button', { class: `pill-btn${!st.loggedIn || LX.soon(ex) ? ' go' : ''}`, type: 'button', 'aria-label': `${st.loggedIn ? (ex.expiresAt ? 'Renew' : 'Sign in again') : 'Sign in'} ${st.account}`, onclick: () => signInSheet(st.account) }, st.loggedIn ? (ex.expiresAt ? 'Renew' : 'Sign in again') : 'Sign in')); };
	const addProfile = () => {
		const name = h('input', { class: 'field', type: 'text', placeholder: 'profile name, e.g. work2', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', 'aria-label': 'New profile name' });
		const go = async () => {
			try { const r = await api('POST', '/api/accounts', { name: name.value }); S.accounts = r.accounts; closeSheet(); toast(`Profile "${r.name}" added. Sign in to it next.`); loadSessions(); paintUsage(); setTimeout(() => signInSheet(r.name), 300); }
			catch (e) { fail(e); }
		};
		name.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
		openSheet(h('div', null, h('h2', null, 'Add a profile'),
			h('div', { class: 'sub mb-2' }, 'Another Claude account on this box. It gets its own config folder (~/.claude-<name>), shows up in the account chips and the New chat dialog, and you sign in to it next.'),
			name, h('div', { class: 'row' }, h('button', { class: 'btn go', type: 'button', onclick: go }, 'Add'), h('button', { class: 'btn', type: 'button', onclick: closeSheet }, 'Cancel'))));
		setTimeout(() => name.focus(), 0);
	};
	Promise.all([api('GET', '/api/claude-login'), LX.load()]).then(([r, cached]) => account.replaceChildren(...(r.accounts || [r]).map((st) => acctRow(st, cached)),
		h('div', { class: 'row mt-1' }, h('button', { class: 'btn', type: 'button', onclick: addProfile }, 'Add profile'))),
	(e) => { if (e.message !== 'Locked') account.replaceChildren(h('div', { class: 'acct' }, h('span', { class: 'ol' }, h('b', null, 'Could not check'), h('span', null, e.message)), h('button', { class: 'pill-btn', type: 'button', onclick: () => signInSheet() }, 'Sign in'))); });

	// Spare logins (Ben, 2026-11-18; lib/spares.mjs): extra Claude logins that pay when a chat's own login hits a usage limit.
	// The chat keeps its own profile (tools, MCP servers, memory, folder); only the login that pays changes.
	const spares = h('div', { id: 'spare-logins' }, h('div', { class: 'sub' }, 'Checking…'));
	const sparesPaint = (v) => {
		const until = (l) => l ? `${{ authentication_failed: 'refused (bad token or key), set aside', billing_error: 'out of credit, set aside' }[l.type] || 'at its limit'} until ${new Date(l.until).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}` : null;
		const seenLine = (s) => { const w = s?.windows || {}; const parts = [w.five_hour ? `5-hour ${w.five_hour.percent}%` : null, w.seven_day ? `week ${w.seven_day.percent}%` : null].filter(Boolean); return parts.length ? `last used: ${parts.join(', ')}` : 'not used yet'; };
		const own = Object.entries(v.limits || {}).filter(([k]) => !k.startsWith('spare:')).map(([k, l]) => `${l.model ? k.replace('@', ', ') + ' only' : k} ${until(l)}`);
		spares.replaceChildren(...[
			h('div', { class: 'sub mb-2' }, 'When a chat\'s own login hits a usage limit, build carries on with the first spare login that has room (same profile, folder, conversation and local tools; claude.ai connectors are off while a spare pays) and goes back once the limit resets. Personal and work never pay for each other. API keys are billed per token and pay only where a profile allows API fallback below; a model\'s own weekly cap (Fable) switches that chat to another model on the same login instead.'),
			...v.spares.map((s) => h('div', { class: 'acct' },
				h('span', { class: 'ol' }, h('b', null, s.kind === 'api' ? `${s.name} · API key` : s.name), h('span', null, [until(s.limited) || (s.kind === 'api' ? null : seenLine(s.seen)), s.kind === 'api' ? `spent $${(s.spent?.today || 0).toFixed(2)} today, $${(s.spent?.total || 0).toFixed(2)} in all` : null].filter(Boolean).join(' · '))),
				h('button', { class: 'pill-btn', type: 'button', onclick: async () => { if (!(await askConfirm({ title: `Remove the spare “${s.name}”?`, body: `Its ${s.kind === 'api' ? 'key' : 'token'} is deleted from build (it stays valid until you revoke it at ${s.kind === 'api' ? 'console.anthropic.com' : 'claude.ai'}).`, ok: 'Remove', danger: true }))) return; try { sparesPaint(await api('POST', '/api/spares/remove', { name: s.name })); } catch (e) { fail(e); } } }, 'Remove'))),
			own.length ? h('div', { class: 'sub mt-1 mb-2' }, `Known limits: ${own.join('; ')}.`) : null, apiPolicy(v, sparesPaint),
			h('label', { class: 'row gap-2 ai-c' }, h('input', { type: 'checkbox', checked: v.on, onchange: async (e) => { try { sparesPaint(await api('PUT', '/api/spares', { on: e.target.checked })); } catch (x) { fail(x); } } }), h('span', null, 'Switch to a spare automatically')),
			h('div', { class: 'row mt-1' }, h('button', { class: 'btn', type: 'button', onclick: () => spareSheet(sparesPaint) }, 'Add a spare login'), h('button', { class: 'btn', type: 'button', onclick: () => apiKeySheet(sparesPaint) }, 'Add an API key'))].filter(Boolean));
	};
	api('GET', '/api/spares').then(sparesPaint, (e) => { if (e.message !== 'Locked') spares.replaceChildren(h('div', { class: 'sub' }, `Could not check (${e.message}).`)); });

	// How much of the plan's limits is used: what /usage prints in a terminal. Also asked after the sheet is up (about a second).
	const usage = h('div', { id: 'claude-usage' }, h('div', { class: 'sub' }, 'Checking…'));
	const resets = (ts) => { const d = new Date(ts); return `Resets ${d.toDateString() === new Date().toDateString() ? 'today' : d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })} at ${d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`; };
	Promise.all([api('GET', `/api/usage?account=${encodeURIComponent(S.status?.account || S.defaultAccount || '')}`), paceMod()]).then(([u, P]) => usage.replaceChildren(h('div', null, u.rows.length
		? [...u.rows.map((r) => h('div', { class: 'use' + rowLvl(r, P), tabindex: '0', role: 'group', 'aria-label': `${r.label}: ${r.percent}% used${P?.tickOf(r) != null ? `, ${Math.round(P.tickOf(r))}% of the window gone` : ''}`, ...paceData(r, S.status?.account || S.defaultAccount || '', 'settings') }, h('div', { class: 'use-top' }, h('b', null, r.label), h('span', null, `${r.percent}% used`)), paceBar('bar', r, P), r.resetsAt ? h('div', { class: 'sub' }, resets(r.resetsAt)) : null)),
			h('div', { class: 'sub uleg' }, 'Bar colour is pace: its usual colour on or under pace; amber past 5 points ahead of the time gone, orange past 15, red past 30 (the part past the pace mark is dashed; early in a window a gap counts for less). Hover, focus or tap a bar for its numbers.')]
		: h('div', { class: 'sub' }, u.why))),
	(e) => { if (e.message !== 'Locked') usage.replaceChildren(h('div', { class: 'sub' }, `Could not check: ${e.message}`)); });

	// how many chats may work at once (Ben, 2026-11-17): no limit by default; a number parks further messages until a slot frees
	let prefs = {}; try { prefs = await api('GET', '/api/prefs'); } catch {}
	// where chats compact their context: the one default (js/compaction.js, loaded with the sheet; task board 2026-12-13)
	const compactPref = h('div', null, h('div', { class: 'sub' }, 'Loading…')); import('/js/compaction.js').then((m) => compactPref.replaceChildren(...m.compactSettings(prefs)), (e) => compactPref.replaceChildren(h('div', { class: 'sub' }, `Could not load: ${e.message}`)));
	const wk = Number(prefs.working) || 0, wkNote = h('div', { class: 'sub' }, 'Applies to every chat and to the board, on all your browsers. Each working chat takes memory on this machine; with a limit, extra messages wait their turn.');
	const custom = h('input', { class: 'field', type: 'number', min: '1', max: '99', inputmode: 'numeric', placeholder: 'Other number', 'aria-label': 'Another limit', value: wk && ![3, 5, 8].includes(wk) ? String(wk) : '' });
	const setWk = (n) => api('PUT', '/api/prefs', { working: n, tab: TAB }).then(() => { toast(n ? `Up to ${n} chats work at once.` : 'No limit on chats working at once.'); again(); }, fail);
	custom.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); const n = Math.floor(Number(custom.value)); if (n >= 1 && n <= 99) setWk(n); } });
	const working = [h('h3', null, 'Chats working at once'), radioList('Chats working at once', [{ value: 0, name: 'No limit', on: !wk }, ...[3, 5, 8].map((n) => ({ value: n, name: String(n), on: wk === n }))], (it) => setWk(it.value)), custom, wkNote];
	// the hold on new turns while a deploy waits to restart (Ben, 2026-11-18: "a setting to globally bypass the queued restart message block")
	const rh = prefs.restartHold !== false;
	const setRh = (on) => api('PUT', '/api/prefs', { restartHold: on, tab: TAB }).then(() => { toast(on ? 'Messages wait for a pending update restart.' : 'Messages go out at once, even while an update waits to restart.'); again(); }, fail);
	const restartHold = [h('h3', null, 'Messages while an update waits'), radioList('Messages while an update waits', [
		{ value: true, name: 'Hold until the restart', desc: 'New messages to idle chats wait as \u201cAfter the update restart\u201d and go out by themselves after it.', on: rh },
		{ value: false, name: 'Send at once', desc: 'They start right away; the restart waits for those turns too, so an update may take longer (it gives up after 45 minutes).', on: !rh }], (it) => setRh(it.value)),
		h('div', { class: 'sub' }, 'Every chat and the board, on all your browsers. Not while the update is actually installing: then they wait a moment.')];
	// following work a chat starts (lib/follows.mjs; Ben, 2026-11-20: "keep the default off unless Ben chooses it")
	const fd = prefs.followDefault === true;
	const setFd = (on) => api('PUT', '/api/prefs', { followDefault: on, tab: TAB }).then(() => { toast(on ? 'Chats follow the work they start, unless they say not to.' : 'Chats follow work they start only when asked.'); again(); }, fail);
	const followPref = [h('h3', null, 'Follow work a chat starts'), radioList('Follow work a chat starts', [
		{ value: false, name: 'Off', desc: 'A chat gets updates on work it starts only when it, or you on its step, turns Follow on.', on: !fd },
		{ value: true, name: 'On', desc: 'Every dispatch, new chat and message to another chat is followed, unless the chat says not to; you can switch it off on its step.', on: fd }], (it) => setFd(it.value)),
		h('div', { class: 'sub' }, 'A followed chat\'s updates (asking you, finished, merged, deployed, failed) show in the chat that started it. Questions and failures make it take a turn; the rest it reads with your next message.')];
	// Scratch chats in the sidebar (2026-11-18, task board): hidden unless pinned, counted on the list's "Recent" label
	const hs = Boolean(prefs.hideScratch);
	const setHs = (on) => api('PUT', '/api/prefs', { hideScratch: on, tab: TAB }).then(() => { setHideScratch(on); toast(on ? 'Scratch chats are hidden unless pinned.' : 'Scratch chats show in the list.'); again(); }, fail);
	const scratchPref = [h('h3', null, 'Scratch chats in the list'), radioList('Scratch chats in the list', [
		{ value: false, name: 'Show them', on: !hs },
		{ value: true, name: 'Hide unless pinned', desc: 'The list says how many are hidden, with a button to show them. The Scratch chip and search still find them.', on: hs }], (it) => setHs(it.value)),
		h('div', { class: 'sub' }, 'On all your browsers.')];
	// job runs in the sidebar (Ben, 2026-11-29: "their own section ... a filter so Ben can show or hide them"; hidden by default)
	const sj = prefs.showJobs === true;
	const setSj = (on) => api('PUT', '/api/prefs', { showJobs: on, tab: TAB }).then(() => { setShowJobs(on); toast(on ? 'Job runs show in their own section.' : 'Job runs are hidden from the list.'); again(); }, fail);
	const jobsPref = [h('h3', null, 'Scheduled job runs in the list'), radioList('Scheduled job runs in the list', [
		{ value: false, name: 'Hide them', desc: 'The list says how many are hidden, with a button to show them. Search still finds them.', on: !sj },
		{ value: true, name: 'Own section', desc: 'One folded "Scheduled runs" row under Pinned that opens into a row per job.', on: sj }], (it) => setSj(it.value)),
		h('div', { class: 'sub' }, 'Runs of scheduled jobs and other claude -p runs (memory dream, backups, digests…). Also the button on the Recent label of the list. On all your browsers.')];
	// the model new chats start on (Ben, 2026-11-17): stored as each new chat's own pick, so its sheet (⌃M) can still change it
	const nmodels = S.models.length ? S.models : [{ value: 'default', name: 'Default' }, { value: 'opus', name: 'Opus' }, { value: 'sonnet', name: 'Sonnet' }, { value: 'haiku', name: 'Haiku' }];
	// one pick per profile (Ben, 2026-11-17: "should have default model by profile"): the chips choose whose list is shown; a profile
	// with no pick of its own follows the older one-for-all value (prefs.newModel)
	const nmAccts = S.accounts.length ? S.accounts : [S.defaultAccount || 'personal'], nmOwn = prefs.newModels || {};
	if (!nmAccts.includes(NM_ACCT)) NM_ACCT = nmAccts.includes(S.status?.account) ? S.status.account : nmAccts.includes(S.defaultAccount) ? S.defaultAccount : nmAccts[0];
	const nmOf = (a) => (Object.hasOwn(nmOwn, a) ? nmOwn[a] : prefs.newModel) || null, nhaiku = nmodels.findIndex((m) => m.value === 'haiku');
	const nmName = (a) => (nmodels[pickedModel(nmodels, { chosen: nmOf(a) })]?.name || nmOf(a) || 'Default').replace(/ \(recommended\)$/, '');
	const many = nmAccts.length > 1, nm = pickedModel(nmodels, { chosen: nmOf(NM_ACCT) });
	const setNm = (m) => api('PUT', '/api/prefs', { newModel: m.value === 'default' ? '' : m.value, account: NM_ACCT, tab: TAB }).then(() => { const who = many ? `New ${NM_ACCT} chats` : 'New chats'; toast(m.value === 'default' ? `${who} use Claude Code\u2019s default model.` : `${who} start on ${m.name}.`); again(); }, fail);
	const newModel = [h('h3', null, 'Model for new chats'),
		many ? h('div', { class: 'chips nmchips', role: 'tablist', 'aria-label': 'Profile' }, nmAccts.map((a) => h('button', { class: 'chip-f' + (a === NM_ACCT ? ' on' : ''), type: 'button', role: 'tab', 'aria-selected': String(a === NM_ACCT), 'data-acct': a, onclick: () => { NM_ACCT = a; again(); } }, a, h('span', { class: 'nmcur' }, nmName(a))))) : null,
		radioList(many ? `Model for new ${NM_ACCT} chats` : 'Model for new chats', nmodels.map((m, i) => ({ value: m.value, name: m.name, desc: m.description, on: i === nm, older: nhaiku >= 0 && i > nhaiku })), setNm),
		h('div', { class: 'sub' }, `${many ? 'Each profile has its own. ' : ''}Chats started from now on, here or by the board, on all your browsers. Voice chats keep their own model. Existing chats keep theirs; change one in its settings (${CTRL}M).`)];
	// the permission mode new chats start in (prefs.newMode; lib/new-mode.mjs): build's default is Run freely; a chat keeps its own afterwards
	const NEW_MODES = [['bypassPermissions', 'Run freely', 'No permission prompts (build\u2019s default).'], ['auto', 'Auto mode', 'Claude Code decides what is safe to run without asking.'], ['acceptEdits', 'Edits allowed', 'File edits go through. Commands ask first, on a card.'], ['default', 'Ask first', 'Asks before edits and commands, on a card.'], ['plan', 'Plan mode', 'Reads and plans. Changes nothing until you approve the plan.']];
	const nmode = NEW_MODES.some(([v]) => v === prefs.newMode) ? prefs.newMode : 'bypassPermissions';
	const newModePref = [h('h3', null, 'Permission mode for new chats'), radioList('Permission mode for new chats', NEW_MODES.map(([value, name, desc]) => ({ value, name, desc, on: value === nmode })),
		(it) => api('PUT', '/api/prefs', { newMode: it.value, tab: TAB }).then(() => { prefs.newMode = it.value; toast(`New chats start in ${it.name}.`); again(); }, fail)),
		h('div', { class: 'sub' }, 'Chats started from now on, here, by the board or the concierge, on all your browsers. Each chat can change its own mode in its settings.')];
	// the model of the meeting minutes keeper (Ben, 2026-12-01: "make the meetings minute use sonnet instead. we should make it a setting"): lib/meeting-minutes.mjs, applied at its next pass
	const mm = ['haiku', 'sonnet', 'opus'].includes(prefs.minutesModel) ? prefs.minutesModel : 'sonnet', mmNames = { haiku: 'Haiku', sonnet: 'Sonnet', opus: 'Opus' };
	const minutesPref = [h('h3', null, 'Meeting minutes model'), radioList('Meeting minutes model', Object.entries(mmNames).map(([value, name]) => ({ value, name: name + (value === 'sonnet' ? ' (default)' : ''), on: value === mm })), (it) => api('PUT', '/api/prefs', { minutesModel: it.value, tab: TAB }).then(() => { toast(`Meeting minutes use ${mmNames[it.value]}.`); again(); }, fail)),
		h('div', { class: 'sub' }, 'Live updates every few minutes are most of the cost: a busy hour is roughly Haiku $0.03, Sonnet $0.60, Opus $1.20. The final pass (End & summarize, Write minutes) uses Sonnet, or Opus when picked here. Applies at the next update.')];
	// the voice and speed are one setting for the whole app (2026-11-18, task board: "it should be global"): they were
	// only reachable from the /voice/ page's sheet, which a chat's conversation bar hides. Same store (voice.json) and routes as that sheet.
	const voiceBox = h('div', { id: 'voice-settings' }, h('div', { class: 'sub' }, 'Checking…'));
	const voicePaint = (s, cb) => { // cb: { m: js/chatterbox-voice.js, cat: the Chatterbox catalog } or null (old service / not loaded: plain voice list)
		const list = s.voices || [], cur = s.voice;
		const set = (b, msg, sel) => api('POST', '/api/voice/settings', b).then((r) => { toast(msg); if (sel !== false) voiceLoad(sel); return r; }, (e) => { fail(e); voiceLoad(sel || undefined); }); // sel: what to focus again after the repaint
		const vsel = h('select', { class: 'field', id: 'voice-pick', 'aria-label': 'Voice' }, list.map((v) => h('option', { value: v, selected: v === cur }, v)));
		if (cb) cb.m.fillVoiceSelect(vsel, list, cur, cb.cat); // grouped Pocket / Chatterbox with readable names
		vsel.addEventListener('change', () => set({ voice: vsel.value }, `Voice: ${vsel.options[vsel.selectedIndex]?.textContent || vsel.value}.`, '#voice-pick'));
		const cbx = cb?.m.chatterboxPanel({ voice: cur, knobs: s.chatterboxKnobs, cat: cb.cat, save: (b) => api('POST', '/api/voice/settings', b), changed: (n) => voiceLoad(n ? '#voice-pick' : undefined), ask: askConfirm, say: (t) => toast(t) });
		// every 0.05 from 0.75 to 2 (Ben, 2026-12-08: "allow for more voice speed granularity"; it was 0.75, 1, 1.25, 1.5, 1.75, 2); the server takes any value in that range
		const sp = Number(s.speed || 1), speeds = Array.from({ length: 26 }, (_, i) => Math.round((0.75 + i * 0.05) * 100) / 100); if (!speeds.some((x) => Math.abs(x - sp) < 0.001)) speeds.push(sp), speeds.sort((a, b) => a - b);
		const ssel = h('select', { class: 'field', id: 'voice-speed', 'aria-label': 'Speaking speed' }, speeds.map((x) => h('option', { value: String(x), selected: Math.abs(x - sp) < 0.001 }, `${x}x`)));
		ssel.addEventListener('change', () => set({ speed: Number(ssel.value) }, `Speaking speed ${ssel.value}x.`, '#voice-speed'));
		const tryBtn = h('button', { class: 'btn', type: 'button', id: 'voice-try', onclick: () => voiceTry(tryBtn) }, 'Try it');
		// the echo filter (task board, 2026-12-12; lib/voice-echo.mjs): how readily his microphone's words are taken for Claude's own voice from
		// the speaker and dropped. Server-wide, so the iPhone app gets it too.
		const ECHO = [['relaxed', 'Relaxed: the old rule, drop only exact repeats the bar held back'], ['normal', 'Normal: drop what matches what Claude was saying as it played'], ['strict', 'Strict: also drop close matches when the timing is unknown (can lose some of your words)']];
		const esel = h('select', { class: 'field', id: 'voice-echo', 'aria-label': 'Echo filter' }, ECHO.map(([v, t]) => h('option', { value: v, selected: v === (s.echo || 'normal') }, t)));
		esel.addEventListener('change', () => set({ echo: esel.value }, `Echo filter: ${esel.value}.`, '#voice-echo'));
		voiceBox.querySelector('#cbx-panel')?.dispose?.(); // a recording in progress stops before the repaint
		voiceBox.replaceChildren(...[
			s.engines ? null : h('div', { class: 'sub' }, 'voice-svc is not running right now.'),
			list.length ? h('label', { class: 'sub d-block mt-2' }, 'Voice', vsel) : null,
			cbx,
			h('label', { class: 'sub d-block mt-2' }, 'Speaking speed', ssel),
			h('div', { class: 'row mt-3' }, tryBtn),
			h('label', { class: 'sub d-block mt-3' }, 'Echo filter (Claude\u2019s voice heard back from the speaker)', esel),
			h('div', { class: 'sub mt-2' }, 'One setting for every chat, conversation mode, Read aloud, the voice page and the Siri Shortcut, on all your browsers. Pause length, talking over Claude and the thinking sound are per browser, in the voice page\u2019s settings.')].filter(Boolean));
	};
	// one sample sentence in the saved voice and speed; a second tap stops it. Played on Read aloud's AudioContext
	// (the page CSP allows no blob: media, and the tap is the gesture that unlocks audio on iOS)
	const voiceTry = (btn) => {
		if (VOICE_TRY) { const t = VOICE_TRY; VOICE_TRY = null; t.ac.abort(); try { t.src?.stop(); } catch {} btn.textContent = 'Try it'; return; }
		readStop(); RD.ctx ||= new (window.AudioContext || window.webkitAudioContext)(); RD.ctx.resume().catch(() => {}); const vol = import('/js/speech-vol.js').then((m) => m.speechOut(RD), () => {}); // the volume's gain node (Read aloud's)
		const me = VOICE_TRY = { ac: new AbortController(), src: null }; btn.textContent = 'Stop';
		const end = () => { if (VOICE_TRY === me) VOICE_TRY = null; if (btn.isConnected) btn.textContent = 'Try it'; };
		fetch('/api/voice/sample', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', signal: me.ac.signal }).then(async (r) => {
			if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `The server said ${r.status}.`);
			const buf = await RD.ctx.decodeAudioData(await r.arrayBuffer()); await vol; if (VOICE_TRY !== me) return;
			const src = me.src = RD.ctx.createBufferSource(); src.buffer = buf; src.connect(RD.out || RD.ctx.destination); src.onended = end; src.start();
		}).catch((e) => { end(); if (e.name !== 'AbortError') fail(e); });
	};
	const voiceLoad = (sel) => Promise.all([api('GET', '/api/voice/state'), import('/js/chatterbox-voice.js').then((m) => m.loadCatalog().then((cat) => (cat ? { m, cat } : null)), () => null)]).then(([s, cb]) => { voicePaint(s, cb); if (sel && voiceBox.isConnected) voiceBox.querySelector(sel)?.focus(); }, (e) => { if (e.message !== 'Locked') voiceBox.replaceChildren(h('div', { class: 'sub' }, `Could not check: ${e.message}`)); });
	voiceLoad();
	const voicePref = [h('h3', null, 'Voice'), voiceBox];
	// microphone sensitivity (2026-11-19, task board: "in the settings panel, not only in the iPhone app's", "for the Mac too"): per device.
	// In the iPhone app it is the app's own energy threshold (Prefs.threshold, sent over the bridge, applied at once); in a browser it is
	// the speech detector's threshold (localStorage.voiceSens, read by voice.js, which the conversation bar embeds; applied at once too).
	const sensNow = NATIVE ? (typeof NV.threshold === 'number' ? MIC_SENS.reduce((a, b) => (Math.abs(b.ios - NV.threshold) < Math.abs(a.ios - NV.threshold) ? b : a)).key : null)
		: (MIC_SENS.some((s) => s.key === localStorage.voiceSens) ? localStorage.voiceSens : 'normal');
	const setSens = (it) => {
		const s = MIC_SENS.find((x) => x.key === it.value); if (!s) return;
		if (NATIVE) { NV.threshold = s.ios; nativePost({ t: 'prefs', threshold: s.ios }); } else localStorage.voiceSens = s.key;
		toast(`Microphone: ${s.name.toLowerCase()}.`); again();
	};
	const sensPref = [h('h3', null, `Microphone sensitivity (${NATIVE ? `this ${appName()}` : 'this browser'})`),
		NATIVE && !sensNow ? h('div', { class: 'sub' }, `This version of the ${appName()} cannot take it from here yet: use App settings above, or install the latest app.`)
			: [radioList('Microphone sensitivity', MIC_SENS.map((s) => ({ value: s.key, name: s.name, desc: s.desc, on: s.key === sensNow })), setSens),
				h('div', { class: 'sub' }, `How loud speech must be before conversation mode takes it as you talking. Applies at once, also mid-conversation. Each device has its own${NATIVE ? ' (the app\u2019s slider in App settings is the same setting)' : ''}.`)]];
	// AirPods press (Ben, 2026-12-08): in conversation mode a single press on the AirPods (a media play/pause) mutes / unmutes the mic.
	// Per device: a browser's localStorage.voiceHeadset ('0' = off; voice/headset.js in the conversation bar reads it, a change applies at
	// once through the storage event); in the iPhone app its own Prefs.headsetMute over the bridge (NV.headsetMute, newer app builds).
	const hsKnows = !NATIVE || typeof NV.headsetMute === 'boolean', hsOn = NATIVE ? NV.headsetMute !== false : localStorage.voiceHeadset !== '0';
	const setAirPods = (on) => { if (NATIVE) { NV.headsetMute = on; nativePost({ t: 'prefs', headsetMute: on }); } else localStorage.voiceHeadset = on ? '1' : '0'; toast(on ? 'AirPods press mutes the mic in conversation mode.' : 'AirPods press left alone.'); };
	const headsetPref = [h('h3', null, `AirPods press (${NATIVE ? `this ${appName()}` : 'this browser'})`),
		!hsKnows ? h('div', { class: 'sub' }, `This version of the ${appName()} cannot take it from here yet: install the latest app.`)
			: [h('label', { class: 'row gap-2 ai-c mt-2 mb-2' }, h('input', { type: 'checkbox', class: 'hs-on', checked: hsOn, onchange: (e) => setAirPods(e.target.checked) }), h('span', null, 'A single press on the AirPods mutes and unmutes the mic')),
				h('div', { class: 'sub' }, `Only while conversation mode is on; a tone says which way it went. Outside conversation mode the press plays and pauses music as usual. Each device has its own${NATIVE ? '' : '. Turn it off if another tab or app should keep its play/pause during a conversation'}.`)]];
	// Conversation sounds (js/cue-settings.js): fetched when the sheet opens, not at page load (no boot request)
	// Pronunciations (js/lexicon-pref.js): his lexicon for the speech synthesizer, fetched when the sheet opens
	const lexPrefBox = () => { const box = h('div', null, h('h3', null, 'Pronunciations')); import('/js/lexicon-pref.js').then((m) => { box.replaceChildren(...m.lexiconPref({ h, api, toast, fail })); if (SQ) applyFilter(); }, () => {}); return box; };
	// Spoken replies (js/speech-vol.js): its volume and mute, loaded when the sheet opens (no boot request)
	const speechPrefBox = () => { const box = h('div', null, h('h3', null, 'Spoken replies')); import('/js/speech-vol.js').then((m) => { box.replaceChildren(...m.speechVolPref({ h, NATIVE, NV, nativePost, ctrl: CTRL })); if (SQ) applyFilter(); }, () => {}); return box; };
	const cuePrefBox = () => { const box = h('div', null, h('h3', null, 'Conversation sounds')); import('/js/cue-settings.js').then((m) => { box.replaceChildren(...m.cueSoundsPref({ h, NATIVE, NV, nativePost, S }).flat()); if (SQ) applyFilter(); }, () => {}); return box; };
	const iphone = NATIVE ? [h('h3', null, appName() === 'iPhone app' ? 'iPhone app' : 'Android app'), h('div', { class: 'sub mb-3' }, 'Google sign-in, and how conversation mode listens (pause length, talking over Claude, sounds).'),
		h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', onclick: () => { closeSheet(); nativePost({ t: 'settings' }); } }, 'App settings'))] : null;
	// the whole app in a window of its own (Ben, 2026-11-17: "another button in the settings to pop out the whole app"; the top bar's ↗ pops out the chat)
	const appWindow = fine && !APPWIN && !POPOUT ? [h('h3', null, 'Window'), h('div', { class: 'sub mb-3' }, 'Open the whole app, sidebar and all, in a window of its own with no tabs.'),
		h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', id: 'popapp', onclick: () => { closeSheet(); popWindow(); } }, 'Pop out the whole app'))] : null;
	// halt everything and restart now (Ben, 2026-11-18): also offered on the bar a waiting deploy shows above the chat
	await Promise.race([restartLoad(), new Promise((r) => setTimeout(r, 1500))]); // a slow answer leaves the last known state
	const rsInfo = RS.info, rsBusy = (rsInfo?.busy || []).filter((b) => b.id !== rsInfo.from).length;
	// where a picture, PDF, video or 3D model clicked in the chat opens on a desktop (Ben, 2026-12-10; js/media-overlay.js): one choice per browser
	const mediaOpenPref = () => { const pane = localStorage.getItem('media-open') === 'pane'; return [h('h3', null, 'Open media from the chat (this browser)'), radioList('Open media from the chat', [{ value: 'overlay', name: 'Overlay', desc: 'Over the chat, sized to the picture or page; Open in file pane moves it beside the chat.', on: !pane }, { value: 'pane', name: 'File pane', desc: 'Straight into the pane beside the chat, as before.', on: pane }], (it) => { localStorage.setItem('media-open', it.value); toast(it.value === 'pane' ? 'Media opens in the file pane.' : 'Media opens in an overlay.'); })]; };
	const restartNow = [h('h3', null, 'Restart build'),
		h('div', { class: 'sub mb-3' }, rsInfo?.going ? 'Restarting right now.' : rsInfo?.pending ? `An update is waiting to restart build once the running work finishes${rsBusy ? ` (${rsBusy === 1 ? '1 chat' : `${rsBusy} chats`} still busy)` : ''}. This stops everything mid-way and restarts now; the update installs first.` : 'Stops every chat mid-way (running turns, open questions, background tasks) and restarts build. Messages sent meanwhile go out after it.'),
		rsInfo?.unsaved?.length ? h('div', { class: 'sub mb-3', id: 'rs-unsaved' }, `Not saved until build restarts: ${rsInfo.unsaved.join(', ')}. ${rsInfo.unsaved.length === 1 ? 'It' : 'They'} could not be read when build started, so build left ${rsInfo.unsaved.length === 1 ? 'it' : 'them'} untouched; changes since then are kept only until the next restart.`) : null, h('div', { class: 'row' }, h('button', { class: 'btn warn', id: 'restart-now', type: 'button', disabled: Boolean(rsInfo?.going), onclick: () => restartNowAsk() }, 'Halt everything and restart now'))];
	const keys = fine ? [h('h3', null, 'Keyboard shortcuts'), h('div', { class: 'sub mb-3' }, 'Every key this page answers to. ? opens the same list from anywhere, as does /shortcuts in the message box.'),
		h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', id: 'show-keys', onclick: keysSheet }, 'Show shortcuts'))] : null;
	// one prompt for every profile (Ben, 2026-11-19; lib/shared-prompt.mjs): each profile's CLAUDE.md imports this file, so terminal
	// sessions and build chats on any account read it when they start. In App Settings only a summary shows (Ben 2026-12-02 design
	// review: the editor was a big box in the middle of the scroll); Edit opens it in a sub-sheet of its own.
	const shared = sharedPromptBox({ h, api, ago, toast, fail, openSheet, backBtn });
	// the system prompt segments: a summary here, the tabs and editors in a sub-sheet
	const promptsSum = h('div', { id: 'prompt-summary' }, h('div', { class: 'sub' }, 'Checking…'));
	api('GET', '/api/prompts').then((r) => promptsSum.replaceChildren(h('div', { class: 'acct' },
		h('span', { class: 'ol' }, h('b', null, `${r.segments.length} segments for ${r.kinds.filter((k) => !k.within).length} kinds of chat`), h('span', null, `${r.segments.filter((s) => s.edited).length} edited · what each kind of chat is told after Claude Code's own prompt`)),
		h('button', { class: 'pill-btn', id: 'prompts-edit', type: 'button', onclick: promptsSheet }, 'Edit'))),
	(e) => { if (e.message !== 'Locked') promptsSum.replaceChildren(h('div', { class: 'sub' }, `Could not read them (${e.message}).`)); });

	/* Pages in a tree, filterable (#52; groups since Ben's 2026-12-02 design review P2-1): pages, tree and filter box come from js/settings-groups.js;
	   below, only which section goes in which group. Every control keeps its id and behaviour; only where it sits changed. */
	const { root, sec, group, none, fq, applyFilter, layout } = settingsGroups({ h, lsGet, lsSet, getQ: () => SQ, setQ: (v) => { SQ = v; }, fresh: o?.again !== true, page: o?.page });
	// Phones and other devices (remote access, js/devices.js): the module loads only when the server has a remote port or paired devices; else the section goes
	const devSec = sec('devices', h('div', { class: 'sub' }, 'Checking\u2026')); api('GET', '/api/devices').then((st) => (st.remote || st.devices.length ? dvMod().then((m) => devSec.replaceChildren(m.devicesBox(st, again))) : devSec.remove())).catch((e) => { if (e.message !== 'Locked') devSec.remove(); });
	const machSec = sec('machines', h('div', { class: 'sub' }, 'Checking\u2026')); api('GET', '/api/machines').then((st) => mcMod().then((m) => machSec.replaceChildren(m.machinesBox(st, again)))).catch((e) => { if (e.message !== 'Locked') machSec.remove(); }); // without MESH_RELAY: VS Code on this server only (docs/dev/remote-machines.md, issue #49)
	layout(h('h2', null, 'Settings'), h('div', { class: 'sfilter' }, fq),
		group('chats', 'Chats', true,
			sec('model', newModel), sec('new-mode', newModePref), sec('new-folder', newFolderPref({ S, keyList, TAB, again })), sec('working', working), sec('follow', followPref), sec('compact', h('h3', null, 'Auto-compact default'), compactPref),
			sec('chat-info', h('div', { class: 'sub' }, `A chat goes to sleep ${me.sleepAfterMin ?? 30} minutes after its last turn, never while something is running in the background. The next message wakes it in about two seconds.`),
				h('div', { class: 'sub mt-2' }, 'New chats start in the permission mode chosen above; each chat can change its own.')),
			sec('scratch', scratchPref), sec('jobs', jobsPref)), group('machines', 'Machines', false, machSec),
		group('look', 'Look', true,
			sec('accent', h('h3', null, 'Accent colour (this browser)'), accentBox()),
			S.accounts.length > 1 && sec('profile-colours', h('h3', null, 'Profile colours (all browsers)'), acctColorBox()),
			sec('text-size', h('h3', null, 'Text size (this browser)'), textSizeBox()),
			sec('font', h('h3', null, 'Font (this browser)'), fontBox()),
			sec('messages', h('h3', null, 'Your messages (this browser)'), msgStyleBox()),
			sec('marks', h('h3', null, 'Sidebar marks (this browser)'), markFxBox()),
			sec('background', h('h3', null, 'Chat background (this browser)'), vizBgBox())),
		group('voice', 'Voice & meetings', false, sec('voice', voicePref), sec('speech-vol', speechPrefBox()), sec('mic', sensPref), sec('headset', headsetPref), sec('cues', cuePrefBox()), sec('lexicon', lexPrefBox()), sec('minutes', minutesPref), sec('keep-audio', keepAudioPref({ prefs, radioList, TAB, again })), sec('insights', insightsPref({ prefs, radioList, TAB, again }))),
		group('notify', 'Notifications', false, sec('notifications', notifications)),
		group('security', 'Security & sharing', false, sec('faceid', faceId), devSec, sec('public', h('h3', null, 'Public links'), sharePrefs()), sec('vault', h('h3', null, 'Vault'), vaultSummary())),
		group('accounts', 'Claude accounts', false, sec('accounts', h('h3', null, 'Claude accounts'), account), sec('usage', h('h3', null, 'Usage'), usage), sec('spares', h('h3', null, 'Spare logins'), spares), WP.seen() && sec('power', powerRatePref({ prefs, TAB, again }))),
		group('tools', 'Tools & prompts', false, sec('tools', h('h3', null, 'Tools & connectors'), toolsSummary()), sec('shared', h('h3', null, 'Shared prompt (every profile)'), shared), sec('system', h('h3', null, 'System prompts'), promptsSum)),
		group('device', 'This device', false, iphone && sec('iphone', iphone), appWindow && sec('window', appWindow), fine && sec('media-open', mediaOpenPref()), keys && sec('keys', keys)),
		group('about', 'About & updates', false,
			sec('address', h('h3', null, 'Address and version'), h('div', { class: 'sub' }, `Tailnet address ${me.ip || 'unknown'} · build ${window.BUILD_VERSION}`), updatesBox(), wnRow,
				h('div', { class: 'sub', id: 'about-version' }, `Version ${SITE.version || 'dev'}${SITE.channel ? ` · channel ${SITE.channel}` : ''}`),
				h('button', { class: 'pill-btn mt-3', type: 'button', onclick: reloadApp }, 'Reload app'), h('button', { class: 'pill-btn mt-3', type: 'button', onclick: () => { ctx.resetHints?.(); toast('Gesture hints will show again.'); } }, 'Show gesture hints again')),
			sec('hold', restartHold), sec('restart', restartNow)),
		none);
	openSheet(root);
	if (SQ) applyFilter();
}
return { appSettingsSheet, toolsSoon, usageIn, PK, openVault: () => vpMod().then((m) => m.vaultPage(), fail), pageLink: (hs) => { const m = /^#\/settings\/([a-z]{2,20})$/.exec(hs || ''); return m ? () => appSettingsSheet({ page: m[1] }) : null; } }; // ⌥⇧V (js/shortcuts.js); #/settings/<page> (#52)
}
