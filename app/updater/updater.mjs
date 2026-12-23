// The updater sidecar (docs/features/packaging.md "Updates"; plan 2026-12-15 section 3). The one container with the Docker socket, so it is
// small and has a FIXED list of things it does, all for ITS OWN compose project:
//   - download a release bundle (only a version listed in the channel's releases.json, only from the configured release address),
//     check the SIGNATURES of releases.json and of the bundle's .sha256 (ECDSA keys in release-keys/, lib/release-sign.mjs; unsigned = refused),
//     check the sha256, unpack it to a staging folder, refuse compose files that ask for more than the shipped ones ever do (lib/compose-check.mjs:
//     privileged, host namespaces, binds outside the install folder, other images), `docker compose pull`      POST /prepare {version}
//   - back up the files the bundle replaces, lay the bundle over the install folder (never .env), move BUILD_TAG, `docker compose up -d`
//     for every service except itself, check /healthz, `claude --version` and the SDK handshake (tools/sdk-handshake.mjs) in the new app,
//     in Linux host mode put the new image's claude in <install>/runner/bin (lib/host-claude-swap.mjs), and put the old files, tag and claude back if that
//     fails within UPDATE_HEALTH_TIMEOUT_S (3 min)                                                   POST /apply {version}
//   - change UPDATE_CHANNEL in .env                                                                  POST /channel {channel}
//   - report what it is doing and the last result                                                    GET /status
// It listens on the compose network only (no published port; nothing but the build container can reach it) and every call needs the shared
// UPDATER_TOKEN (from .env). The app decides WHEN (quiet hours, idle, the hold that keeps new turns out); this decides only HOW.
// It runs docker compose with a clean environment against the install folder's own .env, so COMPOSE_FILE / COMPOSE_PROFILES (';' between
// files on Windows) are the install's own. Same image as the app (it carries the docker CLI), started with `node updater/updater.mjs`.
import http from 'node:http';
import { promises as fs } from 'node:fs';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import { swapHostClaude, restoreHostClaude } from '../lib/host-claude-swap.mjs';
import { loadTrust, withRevoked, revokedFrom, resolveChannel, requireSigned, DEFAULT_KEYS_DIR } from '../lib/release-sign.mjs';
import { checkCompose } from '../lib/compose-check.mjs';
import { validVersion, cmpVersion, tagMoves, envGet, envSet, composeFiles, hostModeOf, windowsOf, runnerChanged, RUNNER_FILES, parseSha, indexUrl, stableUrl, revokedUrl, bundleUrl, CHANNELS } from '../lib/updates-core.mjs';

const E = process.env;
const MOUNT = E.BUILD_INSTALL_MOUNT || '/install';
const TOKEN = E.UPDATER_TOKEN || '';
const PORT = Number(E.UPDATER_PORT || 3010);
const WORK = path.join(MOUNT, '.updates');
const KEYS_DIR = E.RELEASE_KEYS_DIR || DEFAULT_KEYS_DIR; // the trusted release keys in the image; RELEASE_KEYS_DIR is for tests (the compose file does not pass it on)
const HEALTH_S = Number(E.UPDATE_HEALTH_TIMEOUT_S || 180);
const UID = E.BUILD_UID ? Number(E.BUILD_UID) : null, GID = E.BUILD_GID ? Number(E.BUILD_GID) : null;
const log = (...a) => console.log('[updater]', ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- running commands (docker only, fixed argument lists) ---------- */
function run(cmd, args, { env = null, timeoutMs = 600_000, cwd = MOUNT, split = false } = {}) { // split: out is stdout only (for JSON), err the stderr tail
	return new Promise((resolve) => {
		const out = [], errs = []; let size = 0; const keep = split ? 4_000_000 : 12_000;
		const p = spawn(cmd, args, { cwd, env: env || { PATH: E.PATH, HOME: '/tmp', DOCKER_HOST: E.DOCKER_HOST || '' }, stdio: ['ignore', 'pipe', 'pipe'] });
		const t = setTimeout(() => p.kill('SIGKILL'), timeoutMs);
		const eat = (b) => { out.push(b); size += b.length; while (size > keep && out.length > 1) size -= out.shift().length; };
		p.stdout.on('data', eat); p.stderr.on('data', split ? (b) => { errs.push(b); if (errs.length > 20) errs.shift(); } : eat);
		p.on('error', (e) => { clearTimeout(t); resolve({ code: 127, out: String(e.message) }); });
		p.on('close', (code) => { clearTimeout(t); resolve({ code: code ?? 1, out: Buffer.concat(out).toString('utf8').trim(), err: Buffer.concat(errs).toString('utf8').trim() }); });
	});
}
let ownInfo = null;
async function own() { // this container's compose project and mounts, from its own labels
	if (ownInfo) return ownInfo;
	const r = await run('docker', ['inspect', '--format', '{{json .}}', E.HOSTNAME || ''], { timeoutMs: 20_000 });
	let j = null; try { j = JSON.parse(r.out); } catch {}
	ownInfo = { project: j?.Config?.Labels?.['com.docker.compose.project'] || E.COMPOSE_PROJECT_NAME || 'build', image: j?.Image || null, imageRef: j?.Config?.Image || '', id: j?.Id || null, mounts: j?.Mounts || [] };
	return ownInfo;
}
// The install folder must be mounted where the docker CLI in here can hand its relative paths (./data, ./workspace) to the daemon: at its own
// host path, or on Docker Desktop for Windows under /run/desktop/mnt/host/. An old .env without BUILD_INSTALL_DIR / BUILD_INSTALL_MOUNT
// gets "." mounted at /install, which would make compose create empty folders at the wrong place: refuse until install.sh / install.ps1 ran.
async function mountOk() { const o = await own(); const m = o.mounts.find((x) => x.Destination === MOUNT); return Boolean(m && (m.Source === MOUNT || MOUNT.startsWith('/run/desktop/mnt/host/'))); }
async function composeEnv() { // a clean environment: nothing from this container's own .env-derived variables may override the install's .env
	const { sep } = composeFiles(envGet(await readEnv(), 'COMPOSE_FILE'));
	return { PATH: E.PATH, HOME: '/tmp', DOCKER_HOST: E.DOCKER_HOST || '', COMPOSE_PATH_SEPARATOR: sep };
}
async function compose(args, { env = {}, timeoutMs } = {}) {
	const { project } = await own();
	return run('docker', ['compose', '-p', project, '--project-directory', MOUNT, ...args], { env: { ...(await composeEnv()), ...env }, timeoutMs });
}
const envFile = () => path.join(MOUNT, '.env');
const readEnv = async () => { try { return await fs.readFile(envFile(), 'utf8'); } catch { return ''; } };
const own_ = async (p) => { if (UID != null && process.getuid?.() === 0) await fs.chown(p, UID, GID ?? UID).catch(() => {}); };
async function writeJson(f, v) { await fs.mkdir(path.dirname(f), { recursive: true }); await own_(WORK).catch(() => {}); const t = `${f}.tmp`; await fs.writeFile(t, JSON.stringify(v, null, 1) + '\n'); await fs.rename(t, f); await own_(f); }
const readJson = async (f) => { try { return JSON.parse(await fs.readFile(f, 'utf8')); } catch { return null; } };
const sha256 = async (f) => { try { return crypto.createHash('sha256').update(await fs.readFile(f)).digest('hex'); } catch { return null; } };

/* ---------- state ---------- */
let job = null; // { op, version, state: 'running'|'done'|'failed', step, error, startedAt }
let last = null; // the last apply's result (also in .updates/last-result.json, which the new app reads after the restart)
const lastFile = path.join(WORK, 'last-result.json');
const revokedFile = path.join(WORK, 'revoked-keys.json'); // release key ids a signed revoked.json named: never trusted again
const stableSeenFile = path.join(WORK, 'stable-seen.json'); // the newest stable.json "issued" taken: an older statement is a replay
const setStep = (step) => { if (job) job.step = step; log(step); };

async function settings() {
	const text = await readEnv();
	const files = composeFiles(envGet(text, 'COMPOSE_FILE')).files;
	const mode = envGet(text, 'UPDATE_MODE') || E.UPDATE_MODE || 'auto';
	const channel = CHANNELS.includes(envGet(text, 'UPDATE_CHANNEL')) ? envGet(text, 'UPDATE_CHANNEL') : 'stable';
	return { text, files, mode, channel, tag: envGet(text, 'BUILD_TAG') || '', hostMode: hostModeOf(files), windows: windowsOf(files),
		base: envGet(text, 'BUILD_RELEASE_BASE') || E.BUILD_RELEASE_BASE || '', raw: envGet(text, 'BUILD_RELEASE_RAW') || E.BUILD_RELEASE_RAW || '' };
}
const MAX_BYTES = 200 * 1024 * 1024; // a bundle is a few hundred KB; this container has 256 MB
const fetchOpt = async (url) => { try { return await fetchBuf(url, 30_000); } catch { return null; } }; // a signature that cannot be had is "no signature", which requireSigned refuses
async function fetchBuf(url, ms = 600_000) {
	const r = await fetch(url, { signal: AbortSignal.timeout(ms), redirect: 'follow' });
	if (!r.ok) throw new Error(`${url} answered ${r.status}`);
	if (Number(r.headers.get('content-length') || 0) > MAX_BYTES) throw new Error('the download is too large');
	const b = Buffer.from(await r.arrayBuffer()); if (b.length > MAX_BYTES) throw new Error('the download is too large'); return b;
}

/* ---------- prepare: download, verify, unpack to staging, pull ---------- */
async function prepare(version, channel) {
	const s = await settings();
	const cur = tagMoves(s.tag) ? s.tag : E.BUILD_VERSION;
	if (validVersion(cur) && cmpVersion(version, cur) !== 1) throw new Error(`${version} is not newer than ${cur}`); // never a downgrade
	if (CHANNELS.includes(channel)) s.channel = channel; // the channel the app shows, so the two cannot disagree after a hand edit of .env
	// the keys and their roles (release-keys/keys.json), less every key a signed revoked.json ever named (remembered here, so taking the
	// list down later does not trust a revoked key again)
	const trust = withRevoked(await loadTrust(KEYS_DIR), await readJson(revokedFile));
	setStep('reading the release list');
	const iu = indexUrl(s.channel, s), su = stableUrl(s), ru = revokedUrl(s), st = s.channel === 'stable';
	// on stable the list is only needed without a stable statement (resolveChannel says so when it is missing)
	const [index, indexSig, stable, stableSig, revoked, revokedSig] = await Promise.all([st ? fetchOpt(iu) : fetchBuf(iu, 30_000), fetchOpt(`${iu}.sig`), st ? fetchOpt(su) : null, st ? fetchOpt(`${su}.sig`) : null, fetchOpt(ru), fetchOpt(`${ru}.sig`)]);
	const seen = revokedFrom(trust, revoked, revokedSig).filter((i) => !trust.revoked.has(i));
	if (seen.length) await writeJson(revokedFile, [...trust.revoked, ...seen]);
	const seenIssued = (await readJson(stableSeenFile))?.issued || null;
	const res = resolveChannel({ trust, channel: s.channel, index, indexSig, stable, stableSig, revoked, revokedSig, minIssued: seenIssued });
	if (res.issued && (!seenIssued || Date.parse(res.issued) > Date.parse(seenIssued))) await writeJson(stableSeenFile, { issued: res.issued, version: res.version });
	// stable: exactly the version a stable key vouched for; edge: one the signed list names
	if (st ? res.version !== version : !(res.index.releases || []).some((r) => r.version === version)) throw new Error(`${version} is not ${st ? 'the stable release' : `in the ${s.channel} release list`}`);
	const u = bundleUrl(version, s);
	const dir = path.join(WORK, 'stage', version);
	await fs.rm(dir, { recursive: true, force: true }); await fs.mkdir(dir, { recursive: true });
	setStep(`downloading ${u.name}`);
	const tar = await fetchBuf(u.tar);
	let want = res.sha256;   // a stable statement names the bundle's hash itself
	if (!want) {
		const shaBuf = await fetchBuf(u.sha, 30_000);
		requireSigned(res.checksumKeys, shaBuf, await fetchOpt(`${u.sha}.sig`), 'the release checksum', res.index.keyId || '');   // the checksum is trusted only with a valid signature: it is what ties the bundle to the key
		want = parseSha(shaBuf.toString('utf8'));
	}
	if (!want) throw new Error('no checksum published for this release');
	if (crypto.createHash('sha256').update(tar).digest('hex') !== want) throw new Error('the download does not match its checksum');
	const tf = path.join(WORK, 'stage', `${version}.tar.gz`); await fs.writeFile(tf, tar);
	setStep('unpacking');
	// only plain files and folders, nothing absolute, no "..": a link in the archive could make a later member write outside the stage folder (this runs as root)
	const lst = await run('tar', ['-tzvf', tf], { timeoutMs: 60_000 });
	if (lst.code || lst.out.split('\n').some((l) => !/^[-d]/.test(l) || /^\/|(^|\/)\.\.(\/|$)/.test(l.replace(/^\S+\s+\S+\s+\d+\s+\S+\s+\S+\s+/, '')))) { await fs.rm(tf, { force: true }); throw new Error('the bundle holds something other than plain files'); }
	const x = await run('tar', ['-xzf', tf, '-C', dir, '--strip-components=1', '--no-same-owner', '--no-same-permissions'], { timeoutMs: 120_000 });
	await fs.rm(tf, { force: true });
	if (x.code) throw new Error(`could not unpack the bundle: ${x.out.slice(-200)}`);
	const v = (await fs.readFile(path.join(dir, 'VERSION'), 'utf8').catch(() => '')).trim();
	if (v !== version || !(await sha256(path.join(dir, 'compose.yaml')))) throw new Error('the bundle is not the release it should be');
	setStep('checking the compose files');
	await composeSafe(dir, s);
	if (E.UPDATE_PULL !== '0') {
		setStep('pulling the images');
		const p = await compose(['pull', '--ignore-buildable'], { env: tagMoves(s.tag) ? { BUILD_TAG: version } : {}, timeoutMs: 30 * 60_000 });
		if (p.code) throw new Error(`docker compose pull failed: ${p.out.slice(-300)}`);
	}
	await writeJson(path.join(dir, '.prepared.json'), { version, at: Date.now() });
}

// The staged compose files (the install's own COMPOSE_FILE list, taken from the bundle where it has them) must not ask for more than the shipped
// ones do. docker compose merges them, fills in ${VAR}s from the install's .env and makes bind sources absolute; lib/compose-check.mjs reads the result.
async function composeSafe(dir, s) {
	const { project, imageRef } = await own();
	const files = [];
	for (const f of s.files) for (const base of [dir, MOUNT]) { const p = path.join(base, f); if (await sha256(p)) { files.push(p); break; } }
	if (!files.length) throw new Error('the bundle has no compose file');
	const r = await run('docker', ['compose', '-p', project, '--project-directory', MOUNT, '--profile', '*', ...files.flatMap((f) => ['-f', f]), 'config', '--format', 'json'], { env: await composeEnv(), timeoutMs: 60_000, split: true });
	if (r.code) throw new Error(`the release's compose files do not load, so they were not checked: ${r.err.slice(-250)}`);
	let cfg; try { cfg = JSON.parse(r.out); } catch { throw new Error('docker compose config did not print JSON for the release\'s compose files'); }
	const bad = checkCompose(cfg, { installDir: MOUNT, envText: await readEnv(), ownImage: imageRef });
	if (bad.length) throw new Error(`refused: the release's compose files ask for what updates never allow (${bad.length}): ${bad.slice(0, 3).join('; ')}`);
}

/* ---------- apply ---------- */
async function walk(dir, base = dir) {
	const out = [];
	for (const e of await fs.readdir(dir, { withFileTypes: true })) {
		const p = path.join(dir, e.name);
		if (e.isDirectory()) out.push(...await walk(p, base)); else if (e.isFile()) out.push(path.relative(base, p));
	}
	return out;
}
async function buildCid() { const r = await compose(['ps', '-q', 'build']); return r.code ? '' : r.out.split('\n')[0].trim(); }
async function claudeVersion(cid) { if (!cid) return null; const r = await run('docker', ['exec', cid, 'claude', '--version'], { timeoutMs: 30_000 }); return r.code ? null : r.out.split('\n').pop().trim(); }
async function services() { const r = await compose(['config', '--services']); return r.code ? [] : r.out.split('\n').map((x) => x.trim()).filter((x) => x && x !== 'updater'); }
async function upAll() { const sv = await services(); if (!sv.length) return { code: 1, out: 'no services to start (docker compose config --services)' }; return compose(['up', '-d', '--no-build', ...sv], { timeoutMs: 10 * 60_000 }); } // --no-build: only images that were pulled (or are here), never a build from the bundle's files
// the SDK handshake (app/tools/sdk-handshake.mjs): claude started the way chats start it (through the host runner in host mode) answers the
// SDK's initialize, no model call; an older app without the tool (a rollback to a release from before it) is not asked
async function handshake(cid, timeoutS) {
	const has = await run('docker', ['exec', cid, 'sh', '-c', 'test -f tools/sdk-handshake.mjs && echo yes || echo no'], { timeoutMs: 20_000 });
	if (has.code || !/^(yes|no)$/m.test(has.out)) return { ok: false, error: `could not look inside the app: ${has.out.slice(-200)}` }; // the container is down, not a missing tool
	if (/^no$/m.test(has.out)) return { ok: true, skipped: true };
	const r = await run('docker', ['exec', cid, 'node', 'tools/sdk-handshake.mjs', '--timeout-s', String(timeoutS)], { timeoutMs: (timeoutS + 15) * 1000 });
	let j = null; try { j = JSON.parse(r.out.split('\n').filter((l) => l.startsWith('{')).pop() || ''); } catch {}
	return j?.ok ? j : { ok: false, error: j?.error || r.out.slice(-200) || `exit ${r.code}` };
}
// the new app answers /healthz AND runs claude, and (for a version-pinned tag) is the release we asked for; then onReady (Linux host mode: the
// host's claude follows the image; a failure there fails the check at once), then the SDK handshake, all inside the same window
async function healthy(version, pinned, timeoutS = HEALTH_S, { onReady = null } = {}) {
	const end = Date.now() + timeoutS * 1000; let why = 'the app did not start', ready = false;
	while (Date.now() < end) {
		const cid = await buildCid();
		if (cid) {
			const st = await run('docker', ['inspect', '-f', '{{.State.Running}}', cid], { timeoutMs: 20_000 });
			if (st.out === 'true') {
				const h = await run('docker', ['exec', cid, 'curl', '-fsS', '--max-time', '5', 'http://127.0.0.1:3009/healthz'], { timeoutMs: 20_000 });
				if (h.code) why = 'the app is up but /healthz does not answer';
				else {
					const c = await claudeVersion(cid);
					const v = pinned ? (await run('docker', ['exec', cid, 'printenv', 'BUILD_VERSION'], { timeoutMs: 20_000 })).out : version;
					if (!c) why = 'claude --version fails in the app';
					else if (v !== version) why = `the app runs ${v || 'no version'}, not ${version}`;
					else {
						if (onReady && !ready) { try { await onReady(cid, c); } catch (e) { return { ok: false, reason: e.message }; } ready = true; }
						const left = Math.floor((end - Date.now()) / 1000);
						const hs = left >= 5 ? await handshake(cid, Math.min(45, left)) : { ok: false, error: 'no time left in the health window' };
						if (hs.ok) return { ok: true, claude: c, handshake: hs.skipped ? 'skipped' : `${hs.ms} ms` };
						why = `the SDK handshake failed: ${hs.error}`;
					}
				}
			} else why = 'the app container is not running';
		}
		await sleep(3000);
	}
	return { ok: false, reason: why };
}
async function clearHold() { const cid = await buildCid(); if (cid) await run('docker', ['exec', cid, 'sh', '-c', 'rm -f "$DATA_DIR/restart-pending.json"'], { timeoutMs: 20_000 }); }

async function apply(version) {
	const s = await settings();
	const stage = path.join(WORK, 'stage', version);
	if (!(await readJson(path.join(stage, '.prepared.json')))?.version) throw new Error('that version is not prepared');
	const ts = new Date().toISOString().replace(/[:.]/g, '-');
	const fromVersion = (tagMoves(s.tag) ? s.tag : E.BUILD_VERSION) || '';
	const backup = path.join(WORK, 'backup', `${fromVersion || 'old'}-${ts}`);
	const rel = await walk(stage); const created = [], replaced = [];
	const result = { from: fromVersion, to: version, hostMode: s.hostMode, windows: s.windows, startedAt: Date.now() };
	setStep('backing up the files the bundle replaces');
	await fs.mkdir(backup, { recursive: true });
	await fs.copyFile(envFile(), path.join(backup, '.env')).catch(() => {});
	const oldH = {}, newH = {};
	for (const f of RUNNER_FILES) { oldH[f] = await sha256(path.join(MOUNT, f)); newH[f] = await sha256(path.join(stage, f)); }
	result.runnerChanged = runnerChanged(oldH, newH);
	const cidBefore = await buildCid(); const claudeBefore = await claudeVersion(cidBefore);
	const rollback = async (reason) => { // never throws: the app is waiting for a result
		try { return await rollback_(reason); } catch (e) { await clearHold().catch(() => {}); return { ...result, ok: false, rolledBack: true, rollbackHealthy: false, reason: `${reason} (and putting the old version back failed: ${e.message})`, finishedAt: Date.now() }; }
	};
	const rollback_ = async (reason) => {
		setStep('putting the previous version back');
		for (const f of replaced) { const dst = path.join(MOUNT, f); await fs.mkdir(path.dirname(dst), { recursive: true }); await fs.copyFile(path.join(backup, f), dst).catch(() => {}); }
		for (const f of created) await fs.rm(path.join(MOUNT, f), { force: true }).catch(() => {});
		await fs.copyFile(path.join(backup, '.env'), envFile()).catch(() => {});
		if (result.hostClaude?.replaced) result.hostClaude.restored = await restoreHostClaude({ mount: MOUNT, backup, own: own_ }).catch(() => false);
		const up = await upAll();
		const h = up.code ? { ok: false, reason: up.out.slice(-200) } : await healthy(fromVersion, false, HEALTH_S);
		await clearHold();
		if (result.hostClaude?.replaced && !result.hostClaude.restored) reason += ' (and the previous claude could not be put back on the host: run install.sh again)';
		return { ...result, ok: false, rolledBack: true, rollbackHealthy: h.ok, reason, finishedAt: Date.now() };
	};
	let fin;
	try {
		setStep('laying the new files over the install folder');
		for (const f of rel) {
			if (f === '.env' || f === '.prepared.json') continue;
			const src = path.join(stage, f), dst = path.join(MOUNT, f);
			const [a, b] = [await sha256(src), await sha256(dst)];
			if (b === null) created.push(f); else if (a === b) continue; else { await fs.mkdir(path.dirname(path.join(backup, f)), { recursive: true }); await fs.copyFile(dst, path.join(backup, f)); replaced.push(f); }
			await fs.mkdir(path.dirname(dst), { recursive: true });
			await fs.copyFile(src, dst); await fs.chmod(dst, (await fs.stat(src)).mode & 0o777); await own_(dst);
		}
		if (tagMoves(s.tag)) await fs.writeFile(envFile(), envSet(await readEnv(), 'BUILD_TAG', version));
		setStep('starting the new version');
		const up = await upAll();
		if (up.code) fin = await rollback(`docker compose up failed: ${up.out.slice(-200)}`);
		else {
			setStep('checking that it works');
			// Linux host mode: once the new app runs, its claude goes to the host runner (lib/host-claude-swap.mjs); never on Windows
			const onReady = s.hostMode && !s.windows ? async (cid, c) => {
				setStep('putting the new claude on the host');
				result.hostClaude = await swapHostClaude({ mount: MOUNT, backup, expect: c, own: own_,
					copyOut: async (dst) => { const r = await run('docker', ['cp', '-L', `${cid}:/usr/local/bin/claude`, dst], { timeoutMs: 120_000 }); if (r.code) throw new Error(`docker cp failed: ${r.out.slice(-200)}`); },
					versionOf: async (f) => { const r = await run(f, ['--version'], { timeoutMs: 30_000 }); if (r.code) throw new Error(`${path.basename(f)} --version failed: ${r.out.slice(-200)}`); return r.out.split('\n').pop().trim(); } });
				if (result.hostClaude.skipped) log(`host claude: ${result.hostClaude.skipped}`);
				setStep('checking that it works');
			} : null;
			const h = await healthy(version, tagMoves(s.tag), HEALTH_S, { onReady });
			if (!h.ok) fin = await rollback(h.reason);
			else { await clearHold(); fin = { ...result, ok: true, claudeChanged: Boolean(claudeBefore && h.claude && claudeBefore !== h.claude), handshake: h.handshake || null, finishedAt: Date.now() }; }
		}
	} catch (e) { fin = await rollback(`the update stopped: ${e.message}`); }
	last = fin; await writeJson(lastFile, fin);
	if (fin.ok) await fs.rm(stage, { recursive: true, force: true });
	await prune();
	// this updater runs the OLD image; once the new one is up, a detached helper recreates it (it must not recreate itself in its own run)
	if (fin.ok) selfUpdate().catch((e) => log('self update:', e.message));
	return fin;
}
async function prune() { // keep the three newest backups; the host claude (a few hundred MB) only in the newest, the one a rollback would use
	try {
		const d = path.join(WORK, 'backup'); const l = (await fs.readdir(d)).sort();
		for (const x of l.slice(0, Math.max(0, l.length - 3))) await fs.rm(path.join(d, x), { recursive: true, force: true });
		for (const x of l.slice(Math.max(0, l.length - 3), -1)) await fs.rm(path.join(d, x, 'runner', 'bin'), { recursive: true, force: true });
	} catch {}
}
async function selfUpdate() {
	const o = await own(); if (!o.image) return;
	const mount = o.mounts.find((m) => m.Destination === MOUNT); if (!mount) return;
	const { sep } = composeFiles(envGet(await readEnv(), 'COMPOSE_FILE'));
	const name = `build-updater-self-${Date.now()}`;
	const r = await run('docker', ['run', '-d', '--rm', '--user', 'root', '--name', name, '-v', '/var/run/docker.sock:/var/run/docker.sock', '-v', `${mount.Source}:${MOUNT}`, '-w', MOUNT, '-e', `COMPOSE_PATH_SEPARATOR=${sep}`,
		'--entrypoint', 'sh', o.image, '-c', `sleep 5; docker compose -p ${o.project} --project-directory ${MOUNT} up -d --no-deps updater`], { timeoutMs: 60_000 });
	log(r.code ? `self update helper failed: ${r.out.slice(-200)}` : 'self update helper started');
}

/* ---------- http ---------- */
const send = (res, code, body) => { const t = JSON.stringify(body); res.writeHead(code, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(t) }); res.end(t); };
const readBody = (req) => new Promise((resolve) => { let b = '', big = false; req.on('data', (c) => { if (!big) { b += c; if (b.length > 10_000) big = true; } }); req.on('end', () => { try { resolve(big ? null : JSON.parse(b || '{}')); } catch { resolve({}); } }); req.on('error', () => resolve({})); });
const authed = (req) => { const m = /^Bearer (.+)$/.exec(req.headers.authorization || ''); if (!m || !TOKEN) return false; const a = Buffer.from(m[1]), b = Buffer.from(TOKEN); return a.length === b.length && crypto.timingSafeEqual(a, b); };
function start(op, version, fn) {
	job = { op, version, state: 'running', step: 'starting', error: null, startedAt: Date.now() };
	const mine = job;
	fn().then(() => { mine.state = 'done'; mine.step = 'done'; }, (e) => { mine.state = 'failed'; mine.error = String(e.message || e).slice(0, 400); log(`${op} ${version} failed: ${mine.error}`); });
}
export const server = http.createServer(async (req, res) => {
	try {
		if (!authed(req)) return send(res, 401, { error: 'no' });
		const url = new URL(req.url, 'http://x');
		if (req.method === 'GET' && url.pathname === '/status') {
			const s = await settings();
			return send(res, 200, { ok: true, setupOk: await mountOk(), mode: s.mode, channel: s.channel, tag: s.tag, hostMode: s.hostMode, windows: s.windows, job, last: last || await readJson(lastFile) });
		}
		if (req.method !== 'POST') return send(res, 404, { error: 'no such call' });
		const b = await readBody(req); if (!b || typeof b !== 'object') return send(res, 413, { error: 'too large' });
		if (url.pathname === '/channel') {
			if (!CHANNELS.includes(b.channel)) return send(res, 400, { error: 'channel is stable or edge' });
			await fs.writeFile(envFile(), envSet(await readEnv(), 'UPDATE_CHANNEL', b.channel)); return send(res, 200, { ok: true, channel: b.channel });
		}
		if (url.pathname === '/prepare' || url.pathname === '/apply') {
			if (!validVersion(b.version)) return send(res, 400, { error: 'odd version' });
			if ((await settings()).mode === 'off') return send(res, 409, { error: 'updates are off (UPDATE_MODE=off)' });
			if (!(await mountOk())) return send(res, 409, { error: 'The updater is not set up for this folder yet: run install.sh (install.ps1 on Windows) once, which writes BUILD_INSTALL_DIR to .env.' });
			if (job?.state === 'running') return send(res, 409, { error: `already ${job.op === 'apply' ? 'updating' : 'preparing'} ${job.version}` });
			if (url.pathname === '/prepare') start('prepare', b.version, () => prepare(b.version, b.channel)); else start('apply', b.version, () => apply(b.version));
			return send(res, 202, { ok: true, job });
		}
		return send(res, 404, { error: 'no such call' });
	} catch (e) { send(res, 500, { error: String(e.message || e).slice(0, 200) }); }
});
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
	if (!TOKEN) { console.error('[updater] UPDATER_TOKEN is not set (the installer writes it to .env): nothing to serve'); setInterval(() => {}, 1 << 30); }
	else server.listen(PORT, '0.0.0.0', () => log(`listening on ${PORT}, install folder ${MOUNT}`));
	process.on('SIGTERM', () => process.exit(0));
}
