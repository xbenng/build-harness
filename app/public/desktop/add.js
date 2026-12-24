// The Add sheet (Ben, 2026-12-23: one sheet with three choices at the top, instead of a form followed by "Or…" buttons): a new desktop
// here, a computer over RDP or VNC (the form is remote.js's), or a machine through the tunnel (Ben, 2026-12-01: the install one-liners
// with a copy button, and a QR code of the public install page). A choice this server cannot do is left out. ctx: see remote.js.
import { icon } from '/desktop/look.js';
import { connect, hostForm } from '/desktop/remote.js';

const installCmds = (u) => [
	['Windows, for now', `irm ${u}/dl/install.ps1 | iex`, 'In PowerShell. It stays until that window is closed.'],
	['Windows, always on', `irm ${u}/dl/install-service.ps1 | iex`, 'In an admin PowerShell. It stays after sign-out and restarts.'],
	['Mac or Linux', `curl -fsSL ${u}/dl/install.sh | sh`, 'Until it is closed. A shell only, no desktop.']];
async function copyText(ctx, t) {
	try { await navigator.clipboard.writeText(t); ctx.note('Copied'); }
	catch { const ta = ctx.h('textarea', { class: 'clip-ghost' }, t); document.body.append(ta); ta.select(); try { document.execCommand('copy'); ctx.note('Copied'); } catch { ctx.note('Select the line and copy it'); } ta.remove(); }
}
// a row of chips where one is on: { el, get value }
function pick(h, label, opts, onPick = () => {}) {
	let v = opts[0][0];
	const bs = opts.map(([k, t]) => h('button', { class: 'chip', type: 'button', onclick: () => { v = k; paint(); onPick(k); } }, t));
	const paint = () => bs.forEach((b, i) => { const on = opts[i][0] === v; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
	paint();
	return { el: h('div', { class: 'chips', role: 'group', 'aria-label': label }, bs), get value() { return v; } };
}

function deskPart(ctx) {
	const { h, api, note, D } = ctx, scr = document.getElementById('screen').getBoundingClientRect();
	if (!D.ok) return { els: h('p', { class: 'hint mt-0' }, 'TigerVNC is not installed on this machine, so it cannot run desktops.') };
	const here = [Math.max(640, Math.round(scr.width)) & ~1, Math.max(480, Math.round(scr.height)) & ~1].join('x');
	const lab = h('input', { type: 'text', placeholder: 'What it is for (optional)', maxlength: '80' });
	const size = pick(h, 'Size', [['1280x800', '1280 × 800'], ['1920x1080', '1920 × 1080'], ['1024x768', '1024 × 768'], [here, 'This screen']]);
	const full = D.running >= D.max;
	const go = h('button', { class: 'btn pri', type: 'button', disabled: full, onclick: async () => {
		go.disabled = true;
		const [width, height] = size.value.split('x').map(Number);
		try { const j = await api('POST', '/api/desktop', { label: lab.value.trim() || null, width, height }); ctx.closeSheet(); D.list = j.desktops; ctx.open(j.desktop.id); }
		catch (e) { go.disabled = false; note(e.message, 5000); }
	} }, 'Start');
	lab.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !go.disabled) go.click(); });
	return { els: [h('label', { class: 'f' }, 'Name', lab), h('div', { class: 'f' }, 'Size', size.el), full ? h('p', { class: 'hint c-warn dfull' }, `All ${D.max} desktops are in use: stop one to start another.`) : null,
		h('div', { class: 'row end' }, h('button', { class: 'btn', type: 'button', onclick: () => ctx.closeSheet() }, 'Cancel'), go)] };
}
function remotePart(ctx) {
	const { h } = ctx, form = hostForm(ctx, null);
	const go = h('button', { class: 'btn pri', type: 'button', onclick: async () => { go.disabled = true; const s = await form.save(); if (s) await connect(ctx, s); go.disabled = false; } }, 'Save and connect');
	return { els: [form.els, h('p', { class: 'hint' }, 'It opens on a desktop here, where you and Claude can both use it. The password is never shown again, not even to Claude.'),
		h('div', { class: 'row end' }, h('button', { class: 'btn', type: 'button', onclick: () => ctx.closeSheet() }, 'Cancel'), go)] };
}
function tunnelPart(ctx) {
	const { h, D } = ctx, u = D.tunnel.install, done = h('button', { class: 'btn pri', type: 'button', onclick: () => ctx.closeSheet() }, 'Done');
	if (!u) return { els: [h('p', { class: 'hint mt-0' }, 'Set TUNNEL_PUBLIC_URL (your tunnel relay\'s public address) to see the install commands here.'), h('div', { class: 'row end' }, done)] };
	const page = `${u}/`, cmds = installCmds(u), code = h('code'), why = h('p', { class: 'hint' });
	const show = (k) => { const c = cmds[k]; code.textContent = c[1]; why.textContent = `${c[2]} Run this line on the machine: it joins with no approval step and appears under Computers, marked new, within about 15 seconds.`; };
	const os = pick(h, 'Kind of machine', cmds.map((c, i) => [i, c[0]]), show); show(0);
	const qr = h('div', { class: 'qrrow', hidden: true }, h('img', { class: 'qr', src: '/desktop/tunnel-qr.svg', alt: `QR code of ${page}`, width: '132', height: '132', onerror: (e) => { e.target.hidden = true; } }),
		h('div', null, h('a', { href: page, target: '_blank', rel: 'noopener' }, page.replace(/^https?:\/\//, '').replace(/\/$/, '')), h('p', { class: 'hint mt-1' }, 'The install page: scan it from the machine\'s side, or copy the link.'),
			h('button', { class: 'btn mt-2', type: 'button', onclick: () => copyText(ctx, page) }, 'Copy link')));
	const qb = h('button', { class: 'btn first', type: 'button', 'aria-expanded': 'false', onclick: () => { qr.hidden = !qr.hidden; qb.textContent = qr.hidden ? 'Show QR code' : 'Hide QR code'; qb.setAttribute('aria-expanded', String(!qr.hidden)); } }, 'Show QR code');
	return { els: [os.el, h('div', { class: 'cmdrow' }, code, h('button', { class: 'btn', type: 'button', onclick: () => copyText(ctx, code.textContent) }, 'Copy')), why, qr, h('div', { class: 'row end' }, qb, done)] };
}

// seg: 'desk' | 'remote' | 'tunnel': the choice it opens on
export function addSheet(ctx, seg = 'desk') {
	const { h, sheet, D } = ctx;
	const segs = [['desk', 'desk', 'New desktop', deskPart], ctx.remoteOff() ? null : ['remote', 'win', 'RDP or VNC', remotePart], D.tunnel.ok ? ['tunnel', 'link', 'Through the tunnel', tunnelPart] : null].filter(Boolean);
	if (!segs.some((s) => s[0] === seg)) seg = 'desk';
	const body = h('div', { class: 'segbody', role: 'tabpanel' }), parts = new Map(); // kept while the sheet is open: what was typed survives a look at another choice
	const tabs = segs.map(([k, ic, t]) => h('button', { type: 'button', role: 'tab', 'data-seg': k, onclick: () => show(k) }, icon(ic, 20), t));
	const show = (k) => {
		if (!parts.has(k)) parts.set(k, [segs.find((s) => s[0] === k)[3](ctx).els].flat(Infinity).filter(Boolean));
		tabs.forEach((b) => { const on = b.dataset.seg === k; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1; });
		body.replaceChildren(...parts.get(k));
	};
	const bar = h('div', { class: 'seg', role: 'tablist', 'aria-label': 'What to add' }, tabs);
	bar.addEventListener('keydown', (e) => { const i = tabs.indexOf(e.target.closest('button')), d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0; if (i < 0 || !d) return; e.preventDefault(); const b = tabs[(i + d + tabs.length) % tabs.length]; b.click(); b.focus(); });
	sheet(h('h3', null, 'Add'), tabs.length > 1 ? bar : null, body);
	show(seg);
}
