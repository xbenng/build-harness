#!/usr/bin/env node
// Change the trusted release keys in every place a client reads them, in one step (the rotation runbook in docs/features/packaging.md
// "Keys by role"): release-keys/<name>.pem, release-keys/keys.json, the key heredocs in install.sh and $trustedKeys in install.ps1.
// app/test/release-sign.test.mjs checks the three agree; this keeps them agreeing. Only public keys ever pass through here.
//
//   node scripts/release-keys.mjs add PEM --name NAME --roles edge[,stable]   a new key (NAME.pem; its id is computed)
//   node scripts/release-keys.mjs retire ID --not-after YYYY-MM-DD            the key's last day (keys.json only: installers carry no dates)
//   node scripts/release-keys.mjs drop ID                                     remove the key everywhere and list its id in keys.json "revoked"
//   node scripts/release-keys.mjs list                                        id, roles, notAfter, file
//   node scripts/release-keys.mjs revoke-check ID...                          would installs honour a revoked.json naming these ids?
//   --root DIR   the tree to change (default: this repository)
import { readFileSync, writeFileSync, existsSync, unlinkSync } from 'node:fs';
import { createPublicKey, createHash } from 'node:crypto';
import path from 'node:path';

const die = (m) => { console.error(`release-keys: ${m}`); process.exit(1); };
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); if (i < 0) return null; const v = args[i + 1]; if (v == null || v.startsWith('--')) die(`${name} needs a value`); args.splice(i, 2); return v; };
const ROOT = path.resolve(opt('--root') || path.join(import.meta.dirname, '..'));
const KEYS = path.join(ROOT, 'release-keys'), MANIFEST = path.join(KEYS, 'keys.json');
const INSTALL_SH = path.join(ROOT, 'install.sh'), INSTALL_PS1 = path.join(ROOT, 'install.ps1');
const ROLES = new Set(['edge', 'stable']);

function p256(pemIn) {
	const pemText = pemIn.replace(/\r\n/g, '\n');
	if (/PRIVATE KEY/.test(pemText) || !/^-----BEGIN PUBLIC KEY-----$/m.test(pemText)) die('not a public key (PEM): give the public half only (openssl pkey -pubout); a private key never comes here');
	let k; try { k = createPublicKey(pemText); } catch { die('not a public key (PEM)'); }
	if (k.asymmetricKeyType !== 'ec' || k.asymmetricKeyDetails?.namedCurve !== 'prime256v1') die('not an ECDSA P-256 public key');
	const der = k.export({ type: 'spki', format: 'der' });
	return { der, id: createHash('sha256').update(der).digest('hex').slice(0, 16), b64: der.toString('base64') };
}
const pemOf = (b64) => `-----BEGIN PUBLIC KEY-----\n${b64.match(/.{1,64}/g).join('\n')}\n-----END PUBLIC KEY-----\n`;
const readManifest = () => { try { return JSON.parse(readFileSync(MANIFEST, 'utf8')); } catch (e) { return die(`cannot read ${MANIFEST}: ${e.message}`); } };
const manifestText = (m) => {
	const keys = m.keys.map((k) => `    ${JSON.stringify(k).replace(/^\{/, '{ ').replace(/\}$/, ' }').replace(/":/g, '": ').replace(/,"/g, ', "')}`).join(',\n');
	const extra = Object.entries(m).filter(([k]) => !['about', 'keys', 'revoked'].includes(k)).map(([k, v]) => `,\n  ${JSON.stringify(k)}: ${JSON.stringify(v)}`).join('');
	return `{\n  "about": ${JSON.stringify(m.about || '')},\n  "keys": [\n${keys}\n  ],\n  "revoked": ${JSON.stringify(m.revoked || []).replace(/,/g, ', ')}${extra}\n}\n`;
};
// every file's new text is worked out first (any refusal dies before this); then all are written, so a refusal never leaves half a change
// the refusal's tail when the key is the last one of its role: the fix is a second key, never a forced drop
const STANDBY = 'the key rotation runbook';
const lastOf = (m, id, role) => !m.keys.some((x) => x.id !== id && x.roles.includes(role) && !(m.revoked || []).includes(x.id))
	? `; it is the only ${role} key, so a second key made off this machine has to be added first (${STANDBY})` : '';
const writeAll = (files) => { for (const [f, text] of files) if (text === null) unlinkSync(f); else writeFileSync(f, text); };

// install.sh: one heredoc per key, cat >"$t/key-N.<roles>.pem" <<'PEM' ... PEM, inside the else branch of the trust setup
const SH_BLOCK = /^(\t+)cat >"\$t\/key-(\d+)\.([a-z.]+)\.pem" <<'PEM'\n# key ([0-9a-f]{16})[^\n]*\n-----BEGIN PUBLIC KEY-----\n[A-Za-z0-9+/=\n]+?-----END PUBLIC KEY-----\nPEM\n/gm;
function shBlocks(sh) { return [...sh.matchAll(SH_BLOCK)].map((m) => ({ text: m[0], indent: m[1], n: Number(m[2]), roles: m[3], id: m[4], at: m.index })); }
function shAdd(sh, { id, name, b64, roles }) {
	const b = shBlocks(sh); if (!b.length) die('install.sh: no key heredocs found');
	const last = b[b.length - 1], n = Math.max(...b.map((x) => x.n)) + 1;
	const block = `${last.indent}cat >"$t/key-${n}.${roles.join('.')}.pem" <<'PEM'\n# key ${id} (${name})\n${pemOf(b64)}PEM\n`;
	return sh.slice(0, last.at + last.text.length) + block + sh.slice(last.at + last.text.length);
}
function shDrop(sh, id) {
	const b = shBlocks(sh).filter((x) => x.id === id); if (b.length !== 1) die(`install.sh: key ${id} found ${b.length} times`);
	if (shBlocks(sh).length === 1) die('install.sh would trust no key');
	return sh.slice(0, b[0].at) + sh.slice(b[0].at + b[0].text.length);
}
// install.ps1 (CRLF): $trustedKeys = @( one line per key: @{ k = "<b64>"; roles = "<roles>" }   # <id> (<name>) )
function ps1Next(fn) {
	const raw = readFileSync(INSTALL_PS1, 'utf8'), crlf = raw.includes('\r\n'), ps = raw.replace(/\r\n/g, '\n');
	const start = ps.indexOf('  $trustedKeys = @(\n'); if (start < 0) die('install.ps1: no $trustedKeys block');
	const bodyAt = start + '  $trustedKeys = @(\n'.length, end = ps.indexOf('\n  )\n', bodyAt - 1);
	if (end < 0) die('install.ps1: the $trustedKeys block does not end');
	const lines = ps.slice(bodyAt, end + 1).split('\n').filter(Boolean);
	if (!lines.every((l) => /^ {4}@\{ k = "[A-Za-z0-9+/=]+"; roles = "[a-z ]+" \}/.test(l))) die('install.ps1: unexpected lines in $trustedKeys');
	const out = fn(lines); if (!out.length) die('install.ps1 would trust no key');
	const next = ps.slice(0, bodyAt) + out.join('\n') + '\n' + ps.slice(end + 1);
	return crlf ? next.replace(/\n/g, '\r\n') : next;
}

const cmd = args.shift();
if (cmd === 'add') {
	const file = args.shift(), name = opt('--name'), roles = (opt('--roles') || '').split(',').filter(Boolean);
	if (!file || !name || !roles.length) die('usage: add PEM --name NAME --roles edge[,stable]');
	if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) die('--name: lower-case letters, digits and -');
	if (!roles.every((r) => ROLES.has(r))) die('--roles: edge and/or stable');
	const k = p256(readFileSync(file, 'utf8')), m = readManifest();
	if (m.keys.some((e) => e.id === k.id)) die(`key ${k.id} is already listed`);
	if ((m.revoked || []).includes(k.id)) die(`key ${k.id} was revoked`);
	if (existsSync(path.join(KEYS, `${name}.pem`))) die(`release-keys/${name}.pem exists`);
	const sorted = [...roles].sort();
	m.keys.push({ file: `${name}.pem`, id: k.id, roles: sorted, notAfter: null });
	writeAll([
		[path.join(KEYS, `${name}.pem`), pemOf(k.b64)], [MANIFEST, manifestText(m)],
		[INSTALL_SH, shAdd(readFileSync(INSTALL_SH, 'utf8'), { id: k.id, name, b64: k.b64, roles: sorted })],
		[INSTALL_PS1, ps1Next((l) => [...l, `    @{ k = "${k.b64}"; roles = "${sorted.join(' ')}" }   # ${k.id} (${name})`])],
	]);
	console.log(`added ${k.id} (${name}.pem) with ${sorted.join(', ')}`);
} else if (cmd === 'retire') {
	const id = args.shift(), day = opt('--not-after');
	if (!id || !/^\d{4}-\d{2}-\d{2}$/.test(day || '') || Number.isNaN(Date.parse(`${day}T00:00:00Z`))) die('usage: retire ID --not-after YYYY-MM-DD');
	const m = readManifest(), e = m.keys.find((x) => x.id === id); if (!e) die(`no key ${id}`);
	const rest = m.keys.filter((x) => x !== e && x.notAfter == null && !(m.revoked || []).includes(x.id));
	for (const r of e.roles) if (!rest.some((x) => x.roles.includes(r))) die(`retiring ${id} would leave no ${r} key without an end date: add its successor first${lastOf(m, id, r)}`);
	e.notAfter = day; writeAll([[MANIFEST, manifestText(m)]]); console.log(`${id} signs nothing after ${day} (UTC)`);
} else if (cmd === 'drop') {
	const id = args.shift(); if (!id) die('usage: drop ID');
	const m = readManifest(), e = m.keys.find((x) => x.id === id); if (!e) die(`no key ${id}`);
	const rest = m.keys.filter((x) => x !== e);
	// what remains must still sign each role for good: a key with no end date, not revoked
	for (const r of ['edge', 'stable']) if (!rest.some((x) => x.roles.includes(r) && x.notAfter == null && !(m.revoked || []).includes(x.id))) die(`dropping ${id} would leave no ${r} key without an end date${lastOf(m, id, r)}`);
	const b64 = p256(readFileSync(path.join(KEYS, e.file), 'utf8')).b64;
	const sh = shDrop(readFileSync(INSTALL_SH, 'utf8'), id);
	const ps = ps1Next((l) => { const out = l.filter((x) => !x.includes(`"${b64}"`)); if (out.length !== l.length - 1) die(`install.ps1: key ${id} not found once`); return out; });
	m.keys = rest; m.revoked = [...new Set([...(m.revoked || []), id])];
	writeAll([[INSTALL_SH, sh], [INSTALL_PS1, ps], [MANIFEST, manifestText(m)], [path.join(KEYS, e.file), null]]);
	console.log(`dropped ${id} (${e.file}); keys.json revokes it. Publish a stable-signed revoked.json too (packaging.md "Revocation")`);
} else if (cmd === 'list') {
	const m = readManifest();
	for (const e of m.keys) console.log(`${e.id}  ${e.roles.join(',').padEnd(12)} ${String(e.notAfter ?? '-').padEnd(10)}  ${e.file}`);
	if ((m.revoked || []).length) console.log(`revoked: ${m.revoked.join(', ')}`);
} else if (cmd === 'revoke-check') {
	// the rule clients apply to revoked.json (lib/release-sign.mjs revokedFrom): it must be signed by a stable key with no end date, and leave
	// at least one such key out of the list; a list that names them all is ignored by every install, so say so before anyone signs one
	const ids = args.filter((a) => !a.startsWith('--')); if (!ids.length) die('usage: revoke-check ID...');
	const m = readManifest(), live = (x) => !(m.revoked || []).includes(x.id);
	for (const id of ids) if (!m.keys.some((x) => x.id === id) && !(m.revoked || []).includes(id)) die(`no key ${id} in keys.json`);
	const signers = m.keys.filter((x) => x.roles.includes('stable') && x.notAfter == null && live(x)), left = signers.filter((x) => !ids.includes(x.id));
	if (!signers.length) die(`no stable key without an end date is listed, so no revoked.json can be honoured (${STANDBY})`);
	if (!left.length) die(`a revoked.json naming ${ids.join(', ')} would be IGNORED by every install: it names every stable key without an end date (${signers.map((x) => x.id).join(', ')}), and one has to be left to vouch for the list. Add a second stable key made off this machine and ship it in a release first (${STANDBY}).`);
	console.log(`installs would honour a revoked.json naming ${ids.join(', ')}, signed by ${signers.map((x) => x.id).join(' or ')}; ${left.map((x) => x.id).join(', ')} stays trusted for stable`);
} else die('usage: release-keys.mjs add PEM --name NAME --roles R | retire ID --not-after DAY | drop ID | list | revoke-check ID...   [--root DIR]');
