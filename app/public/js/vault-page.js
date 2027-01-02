// The Vault page (Ben, 2026-12-07: "a Vault page to manage everything from his phone"; docs/features/vault.md), a full sheet opened from
// App Settings and loaded on first use (js/settings.js vaultPageMod(): no boot request or bytes). It manages the whole secrets vault, not
// one chat: Bitwarden status, every secret (edit, remove or unlink, move to Bitwarden), linking a Bitwarden item, adding a secret,
// every live grant (revoke) and the audit log. Routes: routes/vault-page.mjs (GET /api/vault, POST /api/vault/{meta,delete,revoke,
// link,migrate,put}, GET /api/vault/bw-search). It never shows a value (the vault never returns one). The only place a value is typed is
// the Add form: a masked field read once into the one POST, then dropped; it is not put in storage, the URL or any later repaint.
import { h, api, ago, trunc, toast, fail } from '/js/core.js';
import { askConfirm } from '/js/confirm.js';
import { signed, faceSign } from '/js/faceid.js';

const STYLE = `#vault-page .vp-row { display: flex; align-items: center; gap: 10px; width: 100%; padding: 10px 0; border: 0; border-bottom: 1px solid var(--line); background: none; color: inherit; font: inherit; text-align: left; }
#vault-page button.vp-row { cursor: pointer; }
#vault-page .vp-l { flex: 1; min-width: 0; overflow-wrap: anywhere; } #vault-page .vp-l b { display: block; font-weight: 600; }
#vault-page .vp-l span { display: block; font-size: var(--fs-13); color: var(--muted); }
#vault-page .vp-bw { display: flex; gap: 8px; align-items: baseline; padding: 10px 12px; border: 1px solid var(--line); border-radius: var(--r-12); overflow-wrap: anywhere; }
#vault-page .vp-dot { flex: none; width: 9px; height: 9px; border-radius: 50%; background: var(--muted); } #vault-page .vp-dot.ok { background: var(--good, #4caf7a); } #vault-page .vp-dot.bad { background: var(--bad); }
#vault-page .vp-tag { display: inline-block; margin: 0 4px 0 0; padding: 0 6px; border-radius: var(--r-pill); border: 1px solid var(--line); font-size: var(--fs-12); color: var(--muted); }
#vault-page .vp-tag.bw { color: var(--accent); border-color: color-mix(in srgb, var(--accent) 50%, transparent); } #vault-page .vp-tag.bad { color: var(--bad); border-color: color-mix(in srgb, var(--bad) 50%, transparent); }
#vault-page .vp-form { display: flex; flex-direction: column; gap: 4px; } #vault-page .vp-form label { font-size: var(--fs-12); font-weight: 600; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); margin-top: 10px; }
#vault-page .vp-form label.vp-chk { display: flex; align-items: center; gap: 8px; text-transform: none; letter-spacing: 0; font-size: var(--fs-14); font-weight: 500; color: inherit; }
#vault-page .vp-btns { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
#vault-page .vp-aud { padding: 8px 0; border-bottom: 1px solid var(--line); font-size: var(--fs-13); overflow-wrap: anywhere; }
#vault-page .vp-aud .vt { color: var(--muted); font-variant-numeric: tabular-nums; margin-right: 6px; } #vault-page .vp-aud code { font-family: var(--mono, monospace); } #vault-page .vp-aud .vc { display: block; color: var(--muted); }
#vault-page .vp-warn { padding: 10px 12px; border: 1px solid var(--line); border-radius: var(--r-12); }
#vault-page .vp-filters { display: flex; gap: 8px; flex-wrap: wrap; margin: 4px 0 6px; } #vault-page .vp-filters select { flex: 1; min-width: 140px; }
#vault-page .vp-search { display: flex; gap: 8px; } #vault-page .vp-search input { flex: 1; min-width: 0; }`;

export const POLICIES = [['ask-each-use', 'Ask every time'], ['ask-once-per-chat', 'Ask once per chat'], ['allow', 'Allow without asking'], ['deny-agents', 'Never for agents']];
export const KINDS = ['api-key', 'token', 'password', 'private-key', 'card', 'bank', 'env', 'other'];
const policyName = (p) => POLICIES.find((x) => x[0] === p)?.[1] || p || '';
const when = (t) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const left = (until) => { const m = Math.max(0, Math.round((until - Date.now()) / 60000)); return m >= 90 ? `${Math.round(m / 60)} h left` : `${m} min left`; };
export const bootstrap = (n) => n === 'bitwarden' || String(n).startsWith('bitwarden/');
export const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '').replace(/-{2,}/g, '-').slice(0, 40);
export const suggestName = (item, field) => { const a = slug(item.name) || 'item', f = slug(String(field).replace(/^field:/, '')) || 'password'; return `${a}/${f}`; };
export const fieldsOf = (it) => { const f = new Set(it.has || []); if (it.username) f.add('username'); if ((it.uris || []).length) f.add('uri'); return [...f].sort((a, b) => (a === 'password' ? -1 : b === 'password' ? 1 : a < b ? -1 : 1)); };
const sel = (opts, cur, attrs) => h('select', { class: 'field', ...attrs }, opts.map(([v, t]) => h('option', { value: v, selected: v === cur }, t)));
const lbl = (t, el) => [h('label', null, t), el];

export function initVaultPage(ctx) {
const { openSheet, closeSheet, go: goTo, backTo } = ctx;
if (!document.getElementById('vault-page-css')) document.head.append(h('style', { id: 'vault-page-css' }, STYLE));
const V = { data: null, chats: null, view: { kind: 'main' }, fName: '', fChat: '', search: { q: '', items: null, busy: false, err: '' }, box: null, busy: false };
const head = (title, sub) => [backTo ? h('button', { class: 'pill-btn sheet-back', type: 'button', onclick: backTo }, '← Settings') : null, h('h2', null, title), sub ? h('div', { class: 'sub' }, sub) : null];
const go = (view) => { V.view = view; paint(); V.box?.scrollTo?.(0, 0); };
async function load() {
	const qs = new URLSearchParams(); if (V.fName) qs.set('name', V.fName); if (V.fChat) qs.set('chat', V.fChat);
	try { V.data = await api('GET', `/api/vault${[...qs].length ? `?${qs}` : ''}`); if (!V.fName && !V.fChat && V.data) V.chats = [...new Set([...V.data.grants.map((g) => g.chat), ...V.data.audit.map((r) => r.chat)].filter(Boolean))]; V.err = ''; } catch (e) { V.err = e.message; }
	paint();
}
// the changes the vault asks Face ID for once stage 2 admin is on (routes/vault-page.mjs GATED): build asks the vault for a challenge over the exact
// request, the passkey signs it here, and the same body goes with the `assertion`. Off: the options call says so and nothing is asked.
const SIGNED = (path, body) => ['meta', 'delete', 'link', 'migrate', 'sudo-protect', 'report', 'rollback'].includes(path) || (path === 'put' && body?.replace === true);
// one POST for everything that changes the vault; then reload and show `msg`
async function act(path, body, msg, then) {
	if (V.busy) return; V.busy = true;
	try { const r = await api('POST', `/api/vault/${path}`, SIGNED(path, body) ? await signed('/api/vault/options', { action: path, ...body }, body) : body); if (msg) toast(typeof msg === 'function' ? msg(r) : msg); V.busy = false; if (then) then(r); await load(); return r; }
	catch (e) { V.busy = false; fail(e); }
}
// Face ID sudo is optional (Ben, 2026-12-07): off = sudo works as before; on = a chat's sudo waits for a card + Face ID, a terminal asks the password
function sudoLine(d) {
	const s = d.stage2;
	if (!s) return null;
	const on = s.sudo === true;
	const flip = async () => {
		const ok = await askConfirm(on ? { title: 'Turn off Face ID sudo?', body: 'Chats and terminals can then run sudo without asking, as before.', ok: 'Turn off' }
			: { title: 'Turn on Face ID sudo?', body: "Each sudo a chat runs then waits for a card here and your Face ID (2 minutes), and sudo in your own terminal asks your login password.", ok: 'Turn on' });
		if (ok) act('sudo-protect', { on: !on }, on ? 'Face ID sudo is off.' : 'Face ID sudo is on.');
	};
	return h('div', { class: 'vp-bw' }, h('span', { class: 'vp-dot' + (on ? ' ok' : '') }),
		h('div', null, h('b', null, `Sudo from chats: ${on ? 'asks Face ID' : 'not protected'}`),
			h('div', { class: 'sub' }, on ? 'Each sudo a chat runs waits for your Face ID; your terminal asks your password.' : s.passkeys ? 'Sudo works without asking, as before.' : 'Sudo works without asking. Register and pin a passkey to be able to turn this on.')),
		on || s.passkeys ? h('button', { class: 'btn sm', type: 'button', onclick: flip }, on ? 'Turn off' : 'Turn on') : null);
}
// the vault in a container: it trusts a passkey only with the code its host command printed (docker compose exec vault vault enroll)
function trustLine(d) {
	const code = h('input', { class: 'field', type: 'text', placeholder: 'XXXXX-XXXXX', autocapitalize: 'characters', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Code from the vault' });
	const submit = async () => {
		const c = code.value.trim();
		if (!c || V.busy) return;
		V.busy = true;
		try {
			const o = await api('POST', '/api/vault/enroll-options', { code: c });
			const r = await api('POST', '/api/vault/enroll', { code: c, assertion: await faceSign(o.options) });
			toast(`The vault now trusts ${r.trusted}.`); V.busy = false; await load();
		} catch (e) { V.busy = false; fail(e); }
	};
	const on = d.stage2.passkeys === true, tap = d.stage2.tap === true;
	return h('div', { class: 'mt-3' }, h('div', { class: 'vp-bw' }, h('span', { class: 'vp-dot' + (tap ? ' bad' : on ? ' ok' : '') }),
		h('div', null, h('b', null, tap ? 'Tap-only: Approve counts without Face ID' : on ? 'Uses are approved with Face ID' : 'No device is trusted yet'),
			tap ? h('div', { class: 'sub' }, 'This stops accidents only: any chat could fake the tap. To require Face ID, remove VAULT_APPROVAL=tap. Changing or removing a secret still takes a trusted device.') : null,
			h('div', { class: 'sub' }, on ? 'To trust another device, run the command below on the computer build runs on and enter its code here.' : `${tap ? 'To trust a device' : 'Until one is, nothing that asks can be used'}. On the computer build runs on, run: docker compose exec vault vault enroll`),
			on ? h('div', { class: 'sub' }, h('code', null, 'docker compose exec vault vault enroll')) : null)),
		h('form', { class: 'vp-search mt-3', onsubmit: (e) => { e.preventDefault(); submit(); } }, code, h('button', { class: 'btn sm', type: 'submit' }, 'Trust this device')));
}
function bwLine(d) {
	const b = d.bw;
	if (!b) return h('div', { class: 'vp-bw' }, h('span', { class: 'vp-dot' }), h('div', null, 'Bitwarden: not known.'));
	const ok = b.ready && b.status === 'unlocked', tone = ok ? 'ok' : b.status === 'error' || b.status === 'unauthenticated' ? 'bad' : '';
	const state = b.status === 'error' ? `error: ${b.error || 'the vault could not ask'}` : ok ? 'connected' : b.status === 'locked' ? 'locked' : b.status === 'unauthenticated' ? 'not signed in' : b.status === 'slow' ? 'slow to answer (try again shortly)' : b.status;
	const bits = [b.serverUrl && b.serverUrl.replace(/^https?:\/\//, ''), b.userEmail, b.synced ? `synced ${ago(b.synced)} ago` : ok ? 'never synced' : ''].filter(Boolean);
	return h('div', { class: 'vp-bw' }, h('span', { class: 'vp-dot ' + tone }), h('div', null, h('b', null, `Bitwarden: ${state}`), bits.length ? h('div', { class: 'sub' }, bits.join(' · ')) : null));
}
const chatName = (d, id8) => d.chats?.[id8]?.title || `chat ${id8}`;
const chatLink = (d, id8) => { const c = d.chats?.[id8]; return c ? h('a', { href: `#/s/${c.id}`, onclick: (e) => { e.preventDefault(); closeSheet(); goTo(`#/s/${c.id}`); } }, chatName(d, id8)) : chatName(d, id8); };
// a generated website password (vault_generate): where it stands, in a few words
const genState = (s) => (s.pending ? `new password pending (try ${s.pending.attempt || 1})${s.pending.unknown ? ' · the chat could not tell: check it' : ''}` : s.verified === 'ok' ? 'verified: login works' : s.verified === 'login failed' ? 'login FAILED with the new password' : s.verified === 'rolled back' ? 'rolled back to the previous password' : s.verified === 'not yet' ? 'not verified yet' : 'current');
function secretRow(s) {
	const bw = s.source === 'bitwarden', boot = bootstrap(s.name);
	return h('button', { class: 'vp-row', type: 'button', onclick: () => go({ kind: 'edit', name: s.name }) }, h('div', { class: 'vp-l' }, h('b', null, s.label || s.name),
		h('span', null, h('span', { class: 'vp-tag d-iblock' + (bw ? ' bw' : '') }, bw ? `bitwarden${s.field ? ` · ${s.field}` : ''}` : boot ? 'local · opens Bitwarden' : 'local'), `${s.name}`),
		h('span', null, `${s.kind || 'other'}${s.sensitivity === 'high' ? ' · high' : ''} · ${policyName(s.policy)}${s.file_ok && s.sensitivity !== 'high' ? ' · file mode' : ''}`),
		s.site ? h('span', null, h('span', { class: 'vp-tag' + (s.pending || s.verified === 'login failed' ? ' bad' : '') }, genState(s)), `${s.site}${s.username ? ` · ${s.username}` : ''}${(s.modes || []).length ? ` · ${s.modes.join('/')} only` : ''}`) : null,
		h('span', null, s.last_used ? `used ${ago(s.last_used)} ago · ${s.uses || 0} use${s.uses === 1 ? '' : 's'}` : 'never used')), h('span', { class: 'sub' }, '›'));
}
function auditRow(d, r) {
	const bad = r.decision === 'deny' || r.decision === 'denied';
	return h('div', { class: 'vp-aud' }, h('span', { class: 'vt' }, when(r.at)), h('b', null, r.name || ''), ' ', h('span', { class: 'sub' }, r.op === 'use' ? r.mode || 'use' : r.op),
		r.decision ? h('span', { class: 'vp-tag' + (bad ? ' bad' : '') }, r.decision) : null, r.exit != null ? h('span', { class: 'vp-tag' + (r.exit ? ' bad' : '') }, `exit ${r.exit}`) : null,
		h('span', { class: 'vc' }, r.chat ? chatLink(d, r.chat) : r.identity || ''), r.detail ? h('span', { class: 'vc' }, h('code', null, trunc(r.detail, 300))) : null, r.reason ? h('span', { class: 'vc' }, `reason: ${trunc(r.reason, 200)}`) : null);
}
function main(d) {
	const head1 = head('Vault', 'Every secret the chats can use, and what they did with them. Claude never sees a value: it asks the vault, and you can be asked first.');
	if (!d.available) return [...head1, h('div', { class: 'vp-warn mt-3' }, `${d.error || 'The vault is not running on this machine'}. Nothing can be managed or shown until it is started.`)];
	const chatIds = [...new Set([...(V.chats || []), ...d.grants.map((g) => g.chat), ...d.audit.map((r) => r.chat), V.fChat && V.fChat.slice(0, 8)].filter(Boolean))]; // the unfiltered list, so a filter does not narrow its own choices
	const grants = d.grants.length ? d.grants.map((g) => h('div', { class: 'vp-row' }, h('div', { class: 'vp-l' }, h('b', null, (d.secrets.find((s) => s.name === g.name)?.label) || g.name), h('span', null, g.name), h('span', null, chatLink(d, g.chat), ` · until ${when(g.until)} (${left(g.until)})${g.by ? ` · ${g.by}` : ''}`)),
		h('button', { class: 'btn sm', type: 'button', onclick: () => act('revoke', { chat: d.chats?.[g.chat]?.id || g.chat, name: g.name }, 'Revoked.') }, 'Revoke'))) : [h('div', { class: 'sub' }, 'None. Anything with a policy of asking will ask first.')];
	const filters = h('div', { class: 'vp-filters' },
		sel([['', 'All secrets'], ...d.secrets.map((s) => [s.name, s.label || s.name])], V.fName, { 'aria-label': 'Show one secret', onchange: (e) => { V.fName = e.target.value; load(); } }),
		sel([['', 'All chats'], ...chatIds.map((c) => [c, chatName(d, c)])], V.fChat.slice(0, 8), { 'aria-label': 'Show one chat', onchange: (e) => { V.fChat = e.target.value; load(); } }));
	const boxed = d.stage2?.container === true; // no Bitwarden, sudo or per-chat grants in a container vault
	return [...head1, ...(boxed ? [trustLine(d)] : [h('div', { class: 'mt-3' }, bwLine(d)), sudoLine(d)]),
		h('div', { class: 'vp-btns' }, h('button', { class: 'btn sm', type: 'button', onclick: () => go({ kind: 'add' }) }, 'Add secret'), boxed ? null : h('button', { class: 'btn sm', type: 'button', onclick: () => go({ kind: 'link' }) }, 'Link a Bitwarden item')),
		h('h3', null, 'Secrets', h('small', null, String(d.secrets.length))),
		...(d.secrets.length ? d.secrets.map(secretRow) : [h('div', { class: 'sub' }, boxed ? 'The vault is empty. Add a secret.' : 'The vault is empty. Add a secret, or link an item from Bitwarden.')]),
		...(boxed ? [] : [h('h3', null, 'Allowed in chats', d.grants.length ? h('small', null, String(d.grants.length)) : null), ...grants]),
		h('h3', null, 'Log', h('small', null, `newest ${d.audit.length}`)), filters,
		...(d.audit.length ? d.audit.map((r) => auditRow(d, r)) : [h('div', { class: 'sub' }, V.fName || V.fChat ? 'Nothing for that filter.' : 'Nothing yet.')])];
}
function edit(d, name) {
	const s = d.secrets.find((x) => x.name === name);
	const back = () => go({ kind: 'main' });
	if (!s) return [...head('Secret', null), h('div', { class: 'vp-warn' }, 'That secret is gone.'), h('div', { class: 'vp-btns' }, h('button', { class: 'btn sm', type: 'button', onclick: back }, 'Back'))];
	const bw = s.source === 'bitwarden', boot = bootstrap(name);
	const label = h('input', { class: 'field', type: 'text', value: s.label || '', maxlength: 100, autocomplete: 'off' });
	const info = h('div', { class: 'sub' }, `${name} · ${bw ? `Bitwarden item, field ${s.field || 'password'}` : 'stored in the vault itself (local)'} · ${s.kind || 'other'}`);
	const back1 = h('button', { class: 'pill-btn sheet-back', type: 'button', onclick: back }, '← Vault');
	if (boot) return [back1, h('h2', null, s.label || name), info, h('div', { class: 'vp-warn mt-3' }, 'This secret opens Bitwarden. It stays in the vault itself, with fixed rules: only its label can be changed, and it cannot be removed or moved.'),
		h('div', { class: 'vp-form' }, ...lbl('Label', label)), h('div', { class: 'vp-btns' }, h('button', { class: 'btn sm', type: 'button', onclick: () => act('meta', { name, label: label.value.trim() }, 'Saved.', back) }, 'Save label'))];
	const policy = sel(d.stage2?.container ? POLICIES.filter(([k]) => k !== 'ask-once-per-chat') : POLICIES, s.policy, { 'aria-label': 'Policy' });
	const sens = sel([['normal', 'Normal'], ['high', 'High (never as a file)']], s.sensitivity || 'normal', { 'aria-label': 'Sensitivity' });
	const file = h('input', { type: 'checkbox', checked: Boolean(s.file_ok) });
	const hours = h('input', { class: 'field', type: 'number', min: 1, max: 168, step: 1, value: s.grant_hours || 8, inputmode: 'numeric' });
	const sync = () => { file.disabled = sens.value === 'high'; }; sens.addEventListener('change', sync); sync();
	const save = () => { const gh = Number(hours.value); if (!(Number.isInteger(gh) && gh >= 1 && gh <= 168)) return fail(new Error('Allow for: 1 to 168 hours')); return act('meta', { name, label: label.value.trim() || name, policy: policy.value, sensitivity: sens.value, file_ok: sens.value === 'high' ? false : file.checked, grant_hours: gh }, 'Saved.', back); };
	const remove = async () => {
		const ok = await askConfirm(bw ? { title: `Unlink ${s.label || name}?`, body: 'This only removes the link in the vault. The item stays in Bitwarden, untouched. Chats lose access to it, and their grants for it go too.', ok: 'Unlink', danger: true }
			: { title: `Remove ${s.label || name}?`, body: 'This deletes the secret from the vault, and every grant for it. It cannot be undone.', ok: 'Remove', danger: true });
		if (ok) act('delete', { name }, (r) => (r.unlinked ? 'Unlinked. The Bitwarden item is untouched.' : 'Removed.'), back);
	};
	// a generated website password: settle a pending one, or go back to the previous password (both values stay in Bitwarden)
	const settle = async (outcome) => {
		const ok = await askConfirm(outcome === 'accepted' ? { title: 'The site took the new password?', body: 'It becomes the current password in Bitwarden, and the old one is kept as previous. Only do this if logging in with the new one works.', ok: 'It took it' }
			: { title: 'The site refused the new password?', body: 'The old password stays current. The new one is kept in the Bitwarden item as a rejected attempt, never deleted.', ok: 'It refused it' });
		if (ok) act('report', { name, outcome }, outcome === 'accepted' ? 'The new password is current.' : 'Kept the old password.');
	};
	const rollback = async () => {
		const seen = s.rotated; await load(); // the view may be stale: a chat may have settled a new password since it was painted
		const cur = V.data?.secrets?.find((x) => x.name === name);
		if (!cur || cur.rotated !== seen || cur.pending || !cur.has_previous) { toast('That password changed meanwhile: look again before going back.'); return; }
		if (await askConfirm({ title: `Go back to the previous password for ${s.site}?`, body: 'The previous password becomes current again; the newer one is kept as previous, so this can be undone the same way.', ok: 'Go back', danger: true })) act('rollback', { name }, 'The previous password is current again.');
	};
	const gen = s.site ? h('div', { class: 'vp-warn mt-3' }, h('b', null, `Website password for ${s.site}${s.username ? ` (${s.username})` : ''}`),
		h('div', { class: 'sub' }, genState(s)),
		s.pending ? h('div', { class: 'sub' }, `Made by `, s.pending.chat ? chatLink(d, s.pending.chat) : 'a chat', ` ${s.pending.at ? `${ago(s.pending.at)} ago` : ''}: ${s.pending.summary || ''}`) : null,
		h('div', { class: 'sub' }, `Typed only into ${s.site}${(s.modes || []).includes('type') ? '; never handed to a command or file' : ''}. Everything (pending, previous, rejected tries) is in its Bitwarden item.`),
		h('div', { class: 'vp-btns' }, s.pending ? h('button', { class: 'btn sm', type: 'button', onclick: () => settle('accepted') }, 'The site took it') : null, s.pending ? h('button', { class: 'btn sm', type: 'button', onclick: () => settle('rejected') }, 'The site refused it') : null,
			s.has_previous && !s.pending ? h('button', { class: 'btn sm warn', type: 'button', onclick: rollback }, 'Go back to the previous password') : null)) : null;
	return [back1, h('h2', null, s.label || name), info, h('div', { class: 'sub' }, s.last_used ? `Used ${ago(s.last_used)} ago · ${s.uses || 0} uses` : 'Never used'), gen,
		h('div', { class: 'vp-form' }, ...lbl('Label', label), ...lbl('Policy', policy), ...lbl('Sensitivity', sens), h('label', { class: 'vp-chk' }, file, 'Allow file mode (a temporary file in RAM)'), ...lbl('Allow for (hours, after one approval)', hours)),
		h('div', { class: 'vp-btns' }, h('button', { class: 'btn sm', type: 'button', onclick: save }, 'Save'),
			bw ? null : h('button', { class: 'btn sm', type: 'button', title: 'Creates a Bitwarden item, checks it, then removes the local copy', onclick: async () => { if (await askConfirm({ title: `Move ${s.label || name} to Bitwarden?`, body: 'It becomes a login item in the Agents folder, is read back and compared, then the local copy is removed.', ok: 'Move' })) act('migrate', { name }, 'Moved to Bitwarden.', back); } }, 'Move to Bitwarden'),
			s.source === 'bitwarden' && s.field && s.field !== 'password' ? null : h('button', { class: 'btn sm', type: 'button', onclick: () => go({ kind: 'add', name, replace: true, label: s.label, secretKind: s.kind }) }, 'Replace value'), // a name linked to a TOTP/username/notes field is changed in Bitwarden itself
			h('button', { class: 'btn sm warn', type: 'button', onclick: remove }, bw ? 'Unlink' : 'Remove'))];
}
function addForm(d, v) {
	const back = () => go({ kind: 'main' });
	const name = h('input', { class: 'field', type: 'text', value: v.name || '', readonly: Boolean(v.replace), placeholder: 'openai/api_key', autocapitalize: 'off', autocomplete: 'off', spellcheck: 'false' });
	const label = h('input', { class: 'field', type: 'text', value: v.label || '', placeholder: 'OpenAI API key', maxlength: 100, autocomplete: 'off' });
	const kind = sel(KINDS.map((k) => [k, k]), v.secretKind || 'api-key', { 'aria-label': 'Kind' });
	kind.addEventListener('change', () => { kind.dataset.touched = '1'; });
	// masked, never autofilled or remembered; the value lives in this element until the one POST, then the view is repainted without it
	const value = h('input', { class: 'field', type: 'password', autocomplete: 'new-password', autocapitalize: 'off', spellcheck: 'false', placeholder: 'the value', 'aria-label': 'Value', name: 'vault-secret-value' });
	const replace = h('input', { type: 'checkbox', checked: Boolean(v.replace) });
	if (!v.replace) name.addEventListener('input', () => { if (!label.value || label.dataset.auto) { label.value = name.value; label.dataset.auto = '1'; } }), label.addEventListener('input', () => delete label.dataset.auto);
	const submit = async () => {
		const keepKind = replace.checked && !v.secretKind && !kind.dataset.touched; // replacing by name keeps the secret's own kind unless Ben picked one
		const b = { name: name.value.trim(), value: value.value, label: label.value.trim() || undefined, ...(keepKind ? {} : { kind: kind.value }), ...(replace.checked ? { replace: true } : {}) };
		if (!b.name || !b.value) return fail(new Error('A name and a value are needed.'));
		const r = await act('put', b, (x) => (x.replaced ? 'Replaced.' : 'Saved.'), back); b.value = ''; if (r) value.value = ''; return r; // on a failure the typed value stays, so Ben need not retype a long token
	};
	return [h('button', { class: 'pill-btn sheet-back', type: 'button', onclick: back }, '← Vault'), h('h2', null, v.replace ? 'Replace value' : 'Add a secret'),
		h('div', { class: 'sub' }, `It goes to ${d.bw?.ready ? 'Bitwarden (names under bitwarden/ stay in the vault itself: they open Bitwarden)' : 'the vault itself (Bitwarden is not ready)'}. The value is sent once and never shown again.`),
		h('form', { class: 'vp-form', onsubmit: (e) => { e.preventDefault(); submit(); } }, ...lbl('Name', name), ...lbl('Label', label), ...lbl('Kind', kind), ...lbl('Value', value), v.replace ? null : h('label', { class: 'vp-chk' }, replace, 'Replace it if the name exists'),
			h('div', { class: 'vp-btns' }, h('button', { class: 'btn sm', type: 'submit' }, 'Save'), h('button', { class: 'btn sm', type: 'button', onclick: back }, 'Cancel')))];
}
function linkView(d, v) {
	const back = () => go({ kind: 'main' });
	const q = h('input', { class: 'field', type: 'search', value: V.search.q, placeholder: 'Search Bitwarden', autocomplete: 'off', autocapitalize: 'off', enterkeyhint: 'search' });
	const run = async () => {
		V.search.q = q.value.trim(); if (!V.search.q) return;
		V.search.busy = true; V.search.err = ''; paint();
		try { V.search.items = (await api('POST', '/api/vault/bw-search', { q: V.search.q })).items; } catch (e) { V.search.err = e.message; V.search.items = null; }
		V.search.busy = false; paint();
	};
	const bar = [h('button', { class: 'pill-btn sheet-back', type: 'button', onclick: back }, '← Vault'), h('h2', null, 'Link a Bitwarden item'), h('div', { class: 'sub' }, 'Only items you link are usable by chats; the rest of Bitwarden stays out of reach. Values are never shown here.')];
	if (v.item) return [...bar, linkForm(d, v, back)];
	const results = V.search.busy ? [h('div', { class: 'sub' }, 'Searching…')] : V.search.err ? [h('div', { class: 'vp-warn' }, V.search.err)] : V.search.items == null ? [] : V.search.items.length ? V.search.items.map((it) => h('button', { class: 'vp-row', type: 'button', onclick: () => go({ kind: 'link', item: it }) }, h('div', { class: 'vp-l' }, h('b', null, it.name), h('span', null, [it.username, ...(it.uris || []).map((u) => u.replace(/^https?:\/\//, ''))].filter(Boolean).join(' · ') || it.type), h('span', null, `has: ${fieldsOf(it).join(', ') || 'nothing linkable'}`)), h('span', { class: 'sub' }, '›'))) : [h('div', { class: 'sub' }, 'No item matches.')];
	return [...bar, h('form', { class: 'vp-search mt-3', onsubmit: (e) => { e.preventDefault(); run(); } }, q, h('button', { class: 'btn sm', type: 'submit' }, 'Search')), ...results];
}
function linkForm(d, v, back) {
	const it = v.item, fields = fieldsOf(it);
	const field = sel(fields.map((f) => [f, f.startsWith('field:') ? `custom: ${f.slice(6)}` : f === 'totp' ? 'totp (the current 6-digit code)' : f]), fields[0], { 'aria-label': 'Field' });
	const name = h('input', { class: 'field', type: 'text', value: suggestName(it, fields[0]), autocapitalize: 'off', autocomplete: 'off', spellcheck: 'false' });
	const label = h('input', { class: 'field', type: 'text', value: it.name, maxlength: 100, autocomplete: 'off' });
	const kind = sel(KINDS.map((k) => [k, k]), 'password', { 'aria-label': 'Kind' });
	const policy = sel(POLICIES, 'ask-once-per-chat', { 'aria-label': 'Policy' });
	field.addEventListener('change', () => { if (name.dataset.edited !== '1') name.value = suggestName(it, field.value); }); name.addEventListener('input', () => { name.dataset.edited = '1'; });
	const dup = d.secrets.some((s) => s.name === name.value);
	return h('form', { class: 'vp-form mt-3', onsubmit: (e) => { e.preventDefault(); act('link', { name: name.value.trim(), item: it.id, field: field.value, label: label.value.trim() || undefined, kind: kind.value, policy: policy.value }, 'Linked.', () => { V.search = { q: '', items: null, busy: false, err: '' }; go({ kind: 'main' }); }); } },
		h('div', { class: 'vp-bw' }, h('div', null, h('b', null, it.name), h('div', { class: 'sub' }, [it.username, ...(it.uris || [])].filter(Boolean).join(' · ')))),
		...lbl('Field', field), ...lbl('Vault name', name), ...lbl('Label', label), ...lbl('Kind', kind), ...lbl('Policy', policy), dup ? h('div', { class: 'sub' }, 'That name is in use: linking will be refused.') : null,
		h('div', { class: 'vp-btns' }, h('button', { class: 'btn sm', type: 'submit' }, 'Link'), h('button', { class: 'btn sm', type: 'button', onclick: () => go({ kind: 'link' }) }, 'Back to results')));
}
function paint() {
	if (!V.box) return;
	const d = V.data;
	let kids;
	if (!d) kids = [...head('Vault'), h('div', { class: 'sub' }, V.err ? `Could not read it (${V.err}).` : 'Loading…')];
	else if (V.view.kind === 'edit') kids = edit(d, V.view.name);
	else if (V.view.kind === 'add') kids = addForm(d, V.view);
	else if (V.view.kind === 'link') kids = linkView(d, V.view);
	else kids = main(d);
	V.box.replaceChildren(...kids.filter(Boolean));
}
function vaultPage() {
	V.data = null; V.view = { kind: 'main' }; V.fName = ''; V.fChat = ''; V.search = { q: '', items: null, busy: false, err: '' }; V.err = '';
	V.box = h('div', { id: 'vault-page', class: 'setsheet' });
	paint(); openSheet(V.box); load();
}
return { vaultPage };
}
