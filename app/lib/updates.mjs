// In-app updates (docs/features/packaging.md "Updates"; Ben, 2026-12-15 "Stage B updater, start now"). The app decides WHEN; the updater
// sidecar (updater/updater.mjs, the only holder of the Docker socket) does the privileged HOW. Only in the Docker install: UPDATER_TOKEN
// (written to .env by the installers) says a sidecar exists. Without one (Ben's native service, a test instance) this does nothing at all.
//
//   every UPDATE_CHECK_MS   read releases.json for the channel (both channels: the signed copy on main); a newer version that is not one
//                           this install rolled back from becomes `available`, with its notes
//   when due                UPDATE_MODE auto: inside the update window (default 01:00-06:00 local), or nothing busy for UPDATE_IDLE_MIN (30);
//                           "Update now" skips the window. Then: updater /prepare (download, checksum, unpack, pull), the HOLD
//                           (DATA_DIR/restart-pending.json, lib/restart-hold.mjs: no new turn starts) until no chat or job has been busy twice in
//                           a row, at most UPDATE_WAIT_MIN (45) min, else the hold is dropped and it tries later; then updater /apply, which
//                           restarts this container, health-checks the new one and rolls back on failure
//   after the restart       the new app reads the updater's last result: "Updated to X" with the release notes (once), or "Rolled back X: reason"
//                           (that version is skipped until a newer one), and a persistent notice when a host-mode runner file changed
// State: DATA_DIR/updates.json, written atomically through one promise chain. Nothing runs at import; timers are unref'd.
import { promises as fs } from 'node:fs';
import { loadState } from './store.mjs';
import path from 'node:path';
import { updatesConfig } from './config.mjs';
import { fromLines } from './release-notes-core.mjs';
import { loadTrust, resolveChannel } from './release-sign.mjs';
import { newState, pickUpdate, notesOf, decideApply, nextWindowStart, parseWindow, applyResult, addHistory, indexUrl, stableUrl, revokedUrl, channelView, validVersion, cmpVersion, runnerNotice, CHANNELS } from './updates-core.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class Updates {
	// cfg: updatesConfig(); version/channel: what this install runs and follows (BUILD_VERSION, UPDATE_CHANNEL); busy() -> [{why}] chats and jobs
	// working now; notify(title, body, {kind}) -> push/toast through lib/notify.mjs; fetch: injectable for tests
	constructor({ file, dataDir, cfg, version, channel, waitHook = false, busy = () => [], hostClaude = () => null, voiceSvc = async () => null, notify = async () => 0, fetch: f = globalThis.fetch, now = () => Date.now(), log = (m) => console.log(m), waitStepMs = 5000 } = {}) {
		this.waitHook = waitHook;
		Object.assign(this, { file, dataDir, cfg, version: version || '', envChannel: CHANNELS.includes(channel) ? channel : 'stable', busy, hostClaude, voiceSvc, notifyFn: notify, fetch: f, now, log, waitStepMs });
		this.state = newState(); this.loaded = null; this.saving = Promise.resolve(); this.timers = []; this.flight = null; this.lastBusyAt = now(); this.lastTick = 0; this.index = null; this.updater = null; this.cancel = false;
	}
	get supported() { return Boolean(this.cfg.token && validVersion(this.version) && this.cfg.mode !== 'off'); }
	get channel() { return CHANNELS.includes(this.state.channel) ? this.state.channel : this.envChannel; }

	/* ----- state file ----- */
	load() {
		return (this.loaded ||= (async () => {
			const st = await loadState(this.file, null); if (st.data) this.state = { ...newState(), ...st.data }; this.readOnly = !st.writable; // missing, bad or unreadable: the state in memory stays // bad JSON set aside, unreadable left as it is (lib/store.mjs)
		})());
	}
	save() {
		if (this.readOnly) return this.saving;
		const data = JSON.stringify(this.state, null, 1), tmp = `${this.file}.${process.pid}.tmp`;
		return (this.saving = this.saving.then(async () => { await fs.mkdir(path.dirname(this.file), { recursive: true }); await fs.writeFile(tmp, data, { mode: 0o600 }); await fs.rename(tmp, this.file); }).catch((e) => this.log(`[updates] cannot save: ${e.message}`)));
	}
	set(patch) { this.state = { ...this.state, ...patch }; return this.save(); }

	/* ----- talking to the updater ----- */
	async call(method, p, body) {
		const r = await this.fetch(`${this.cfg.url}${p}`, { method, headers: { authorization: `Bearer ${this.cfg.token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20_000) });
		const j = await r.json().catch(() => ({}));
		if (!r.ok) throw new Error(j.error || `the updater answered ${r.status}`);
		return j;
	}
	// the updater's state for the page, at most every 10 s
	// the speech service's /health (lib/voice.mjs engines()): its release version beside the app's, at most every 30 s
	async refreshVoice() {
		if (this.now() - (this.voiceAt || 0) < 30_000) return this.voicePending;
		this.voiceAt = this.now();
		this.voicePending = Promise.resolve().then(() => this.voiceSvc()).catch(() => null);
		const h = await this.voicePending;
		this.voicePending = null;
		this.voiceSeen = h ? { version: typeof h.version === 'string' ? h.version.slice(0, 40) : null, stt: h.stt_model || null, tts: h.tts_engine || null, turn: Boolean(h.turn_model) } : null;
	}
	async refreshStatus() { const v = this.refreshVoice(); if (this.voiceSeen === undefined) await (this.voicePending || v); /* until the first answer every caller waits for it; later calls show the last answer and refresh behind it */ if (this.supported && this.now() - (this.statusAt || 0) > 10_000) { this.statusAt = this.now(); await this.updaterStatus(); } }
	async updaterStatus() { try { return (this.updater = await this.call('GET', '/status')); } catch { return (this.updater = null); } }

	/* ----- the release list ----- */
	async check({ manual = false } = {}) {
		await this.load();
		if (!this.supported) return this.view();
		const at = this.now();
		try {
			// the list is offered only when its signature is good, the stable channel only under a stable key (lib/release-sign.mjs
			// resolveChannel; the updater checks it all again before it installs anything, with the revocations and the newest stable
			// statement it remembers, which this display check does not: at worst it offers what the updater then refuses)
			const iu = indexUrl(this.channel, this.cfg), o = () => ({ signal: AbortSignal.timeout(20_000), redirect: 'follow' }); // one timeout per fetch
			const opt = async (u) => { try { const x = await this.fetch(u, o()); return x.ok ? Buffer.from(await x.arrayBuffer()) : null; } catch { return null; } };
			const st = this.channel === 'stable', su = stableUrl(this.cfg), ru = revokedUrl(this.cfg);
			let index = null;
			if (st) index = await opt(iu); // stable: a stable statement alone is enough (resolveChannel)
			else { const r = await this.fetch(iu, o()); if (!r.ok) throw new Error(`the release list answered ${r.status}`); index = Buffer.from(await r.arrayBuffer()); }
			const [indexSig, stable, stableSig, revoked, revokedSig] = await Promise.all([opt(`${iu}.sig`), st ? opt(su) : null, st ? opt(`${su}.sig`) : null, opt(ru), opt(`${ru}.sig`)]);
			const res = resolveChannel({ trust: await (this.trust ??= loadTrust(this.cfg.keysDir)), channel: this.channel, index, indexSig, stable, stableSig, revoked, revokedSig, now: this.now() });
			this.index = channelView(res, this.channel);
			const found = pickUpdate({ current: this.version, channel: this.channel, index: this.index, bad: this.state.bad });
			await this.set({ lastCheck: at, lastCheckError: null, available: found });
		} catch (e) { await this.set({ lastCheck: at, lastCheckError: String(e.message || e).slice(0, 200) }); if (manual) throw e; }
		return this.view();
	}

	/* ----- when ----- */
	// one minute: note whether anything is busy, read releases.json when due, start an update when it is time
	async tick() {
		await this.load();
		if (!this.supported) return;
		await this.bootOnce(); // a restart an update caused is settled first (boot), never raced by a new start
		if (this.state.applying) return;
		const t = this.now(); if (this.busy().length) this.lastBusyAt = t;
		if (this.flight) return;
		if (t - (this.state.lastCheck || 0) >= this.cfg.checkMs) await this.check();
		const a = this.state.available; if (!a) return;
		if ((this.state.retryAfter || 0) > t) return; // after a failure or a postponed wait: not every minute
		const d = decideApply({ mode: this.cfg.mode, paused: this.state.paused, now: new Date(t), windowSpec: this.cfg.window, idleMs: t - this.lastBusyAt, idleMin: this.cfg.idleMin });
		if (d.go) return this.start(a.version, { force: false });
		await this.tellOnce(`avail:${a.version}`, `Update ${a.version} available`, this.cfg.mode === 'notify' ? 'Open Settings, Updates, to install it.' : `It installs ${parseWindow(this.cfg.window) ? 'in the update window' : 'when nothing is busy'}.`, 'done');
	}
	async tellOnce(key, title, body, kind) { if (this.state.notified?.[key]) return; await this.set({ notified: { ...this.state.notified, [key]: this.now() } }); await this.say(title, body, kind); }
	async say(title, body, kind = 'done') { if (!this.cfg.notify) return; try { await this.notifyFn(title, body, { kind }); } catch (e) { this.log(`[updates] notify: ${e.message}`); } }

	/* ----- the update itself ----- */
	// "Update now" (force) or the automatic start. Returns at once; the work runs in the background (one at a time).
	async start(version, { force = false } = {}) {
		await this.load();
		if (!this.supported) throw Object.assign(new Error('Updates are not set up on this install.'), { status: 409 });
		if (this.flight) return this.view();
		if (!validVersion(version)) throw Object.assign(new Error('No update to install.'), { status: 409 });
		this.cancel = false; if (force) this.state.retryAfter = 0;
		this.flight = this.run(version, { force }).catch((e) => this.log(`[updates] ${e.message}`)).finally(() => { this.flight = null; });
		return this.view();
	}
	hold(going) { // the restart hold lib/restart-hold.mjs reads: no new turns start while it stands
		const f = path.join(this.dataDir, 'restart-pending.json'), now = this.now();
		const until = now + (going ? 15 * 60_000 : this.cfg.holdMaxMin * 60_000 + 600_000);
		return fs.writeFile(`${f}.tmp`, JSON.stringify({ until, since: this.state.holdSince || now, by: '/updates/auto', from: '', ...(going ? { going: true } : {}) }) + '\n').then(() => fs.rename(`${f}.tmp`, f));
	}
	unhold() { return fs.unlink(path.join(this.dataDir, 'restart-pending.json')).catch(() => {}); }
	async waitIdle() { // no chat or job busy twice in a row (checks are waitStepMs apart); false = gave up after UPDATE_WAIT_MIN or was cancelled
		const end = this.now() + this.cfg.holdMaxMin * 60_000; let quiet = 0;
		while (!this.cancel) {
			if (this.busy().length) { quiet = 0; this.lastBusyAt = this.now(); } else if (++quiet >= 2) return true;
			if (this.now() >= end) return false;
			await sleep(this.waitStepMs);
		}
		return false;
	}
	async run(version, { force }) {
		const from = this.version;
		try {
			await this.set({ phase: 'preparing', target: version, lastError: null });
			await this.call('POST', '/prepare', { version, channel: this.channel });
			await this.waitJob('prepare', version, 40 * 60_000);
			await this.set({ phase: 'waiting', holdSince: this.now() });
			await this.tellOnce(`wait:${version}`, `Update to ${version} waiting for idle`, 'It starts when no chat or job is busy; new messages wait until then.', 'done');
			await this.hold(false);
			const idle = await this.waitIdle();
			if (!idle) {
				await this.unhold();
				await this.set({ ...addHistory(this.state, { type: 'postponed', from, to: version, reason: this.cancel ? 'cancelled' : `still busy after ${this.cfg.holdMaxMin} minutes; will try again` }), phase: 'idle', target: null, retryAfter: this.now() + 30 * 60_000 });
				return;
			}
			await this.hold(true);
			await this.set({ phase: 'applying', applying: { from, to: version, at: this.now() } });
			await this.call('POST', '/apply', { version });
			// the updater now restarts this container: this process normally ends here. If it survives, read the result.
			await this.resolveApplying(10 * 60_000);
		} catch (e) { await this.failed(version, from, e); }
	}
	// an update that did not start or stopped early: hold dropped, history, a back-off, one push per version (run() and boot() both end here)
	async failed(version, from, e) {
		await this.unhold();
		this.log(`[updates] ${version} not installed: ${e.message}`);
		await this.set({ ...addHistory(this.state, { type: 'failed', from, to: version, reason: e.message }), phase: 'idle', target: null, applying: null, lastError: String(e.message).slice(0, 300), retryAfter: this.now() + 3600_000 });
		if (!this.state.notified?.[`fail:${version}`]) { await this.set({ notified: { ...this.state.notified, [`fail:${version}`]: this.now() } }); await this.say(`Update to ${version} did not start`, String(e.message).slice(0, 160), 'failed'); }
	}
	async waitJob(op, version, maxMs) {
		const end = this.now() + maxMs;
		while (this.now() < end) {
			const st = await this.updaterStatus(); const j = st?.job;
			if (j && j.op === op && j.version === version) { if (j.state === 'failed') throw new Error(j.error || `${op} failed`); if (j.state === 'done') return; }
			await sleep(Math.min(2000, this.waitStepMs));
		}
		throw new Error(`the updater did not finish (${op}) in time`);
	}
	/* After /apply (or at boot after the restart it caused): find the updater's result for this update and record it. */
	async resolveApplying(maxMs = 5 * 60_000) {
		const ap = this.state.applying; if (!ap) return;
		const end = this.now() + maxMs;
		do {
			const st = await this.updaterStatus(); const r = st?.last;
			if (r && r.to === ap.to && (r.finishedAt || 0) >= ap.at - 1000) return this.finish(r);
			const j = st?.job; if (j && j.op === 'apply' && j.version === ap.to && j.state === 'failed' && (j.startedAt || 0) >= ap.at - 1000) throw new Error(j.error || 'the updater stopped before it could install');
			if (this.version === ap.to && !st) { /* the new app is running; the updater is restarting too */ }
			await sleep(Math.min(3000, this.waitStepMs));
		} while (this.now() < end);
		if (this.version === ap.to) return this.finish({ ok: true, from: ap.from, to: ap.to });
		await this.unhold();
		await this.set({ ...addHistory(this.state, { type: 'unknown', from: ap.from, to: ap.to, reason: 'the updater gave no result' }), applying: null, phase: 'idle', target: null, retryAfter: this.now() + 3600_000 });
	}
	// server.mjs wires What's new (lib/release-notes.mjs) after other boot steps; with waitHook, finish() waits for it (30 s at most)
	set onUpdated(fn) { this.hook = fn; for (const r of this.hookWaiters || []) r(); this.hookWaiters = []; }
	get onUpdated() { return this.hook; }
	async finish(result) {
		if (this.waitHook && !this.hook) { let t; const ready = new Promise((r) => { (this.hookWaiters ||= []).push(r); t = setTimeout(r, 30_000); t.unref?.(); }); await ready; clearTimeout(t); }
		const notes = notesOf(this.index, result.to);
		this.state = applyResult(this.state, result, { changes: notes, now: this.now() });
		await this.save(); await this.unhold();
		// What's new (lib/release-notes.mjs) tells about the update itself: its toast and batched push replace "Updated to X"
		const told = this.onUpdated ? await Promise.resolve(this.onUpdated(result.ok ? { kind: 'update', at: this.now(), version: result.to, notes: fromLines(notes) } : { kind: 'rollback', at: this.now(), version: result.to, reason: result.reason || 'the new version did not start' })).then((r) => Boolean(r), (e) => { this.log(`[updates] release notes: ${e.message}`); return false; }) : false;
		if (result.ok && told) { const n = this.state.notices.runner; if (n) await this.say('Runner changed', runnerNotice(n.files, { windows: Boolean(result.windows) }), 'ask'); }
		else if (result.ok) {
			await this.say(`Updated to ${result.to}`, notes[0] ? `What's new: ${notes[0]}${notes.length > 1 ? ` and ${notes.length - 1} more` : ''}` : 'See Settings, Updates, for what changed.', 'done');
			const n = this.state.notices.runner; if (n) await this.say('Runner changed', runnerNotice(n.files, { windows: Boolean(result.windows) }), 'ask');
		} else await this.say(`Rolled back ${result.to}`, `${result.reason || 'the new version did not start'}. This version is skipped until a newer one.`, 'failed');
	}
	bootOnce() { return (this.bootP ||= this.boot()); }
	// at boot: a restart that an update caused? (the updater's result, or the new BUILD_VERSION, says how it went)
	async boot() {
		await this.load();
		if (!this.supported) return;
		if (this.state.phase === 'waiting' || this.state.phase === 'preparing') { await this.unhold(); await this.set({ phase: 'idle', target: null }); }
		if (this.state.applying) {
			if (!this.index) { try { await this.check(); } catch {} }
			const ap = this.state.applying; this.flight = this.resolveApplying().catch((e) => this.failed(ap.to, ap.from, e)).finally(() => { this.flight = null; });
		}
	}
	async setChannel(channel) {
		if (!CHANNELS.includes(channel)) throw Object.assign(new Error('Channel is stable or edge.'), { status: 400 });
		await this.load(); if (!this.supported) throw Object.assign(new Error('Updates are not set up on this install.'), { status: 409 });
		await this.call('POST', '/channel', { channel });
		await this.set({ channel, available: null, lastCheck: null, retryAfter: 0 }); await this.check();
		return this.view();
	}
	async pause(on) { await this.load(); await this.set({ paused: Boolean(on) }); return this.view(); }
	async dismiss(what) {
		await this.load();
		if (what === 'runner') { const { runner, ...rest } = this.state.notices || {}; await this.set({ notices: rest }); }
		else if (what === 'whatsnew' && this.state.whatsNew) await this.set({ whatsNew: { ...this.state.whatsNew, seen: true } });
		return this.view();
	}
	cancelWait() { this.cancel = true; }

	/* ----- what the page shows ----- */
	view() {
		const s = this.state, t = new Date(this.now()), w = this.cfg.window;
		const base = { supported: this.supported, version: this.version || null, channel: this.channel, mode: this.cfg.mode, claude: this.hostClaude() || null, voice: this.voiceView() }; // claude: host mode's claude vs the SDK's (lib/claude-version.mjs)
		if (!this.supported) return { ...base, reason: !this.cfg.token ? 'no updater here' : this.cfg.mode === 'off' ? 'updates are off' : 'not a release build' };
		const next = nextWindowStart(t, w);
		return { ...base, paused: s.paused, lastCheck: s.lastCheck, lastCheckError: s.lastCheckError, available: s.available, phase: s.phase, target: s.target, window: parseWindow(w) ? w : null, inWindow: Boolean(next && next.getTime() === t.getTime()),
			nextWindow: next && next.getTime() !== t.getTime() ? next.getTime() : null, idleMin: this.cfg.idleMin, history: s.history, whatsNew: s.whatsNew && !s.whatsNew.seen ? s.whatsNew : null,
			runnerNotice: s.notices?.runner ? { ...s.notices.runner, text: runnerNotice(s.notices.runner.files, { windows: Boolean(s.notices.runner.windows) }) } : null, updaterOk: this.updater ? this.updater.setupOk !== false : null, bad: s.bad };
	}

	// voice: null = no speech service answered (voice off or down); state 'differs' when both are release versions and not the same
	voiceView() {
		const v = this.voiceSeen;
		if (!v) return null;
		const state = !validVersion(v.version) || !validVersion(this.version) ? 'unknown' : v.version === this.version ? 'same' : 'differs';
		return { ...v, state };
	}

	/* ----- timers ----- */
	startTimers() {
		this.stop();
		const first = setTimeout(() => { this.bootOnce().catch((e) => this.log(`[updates] ${e.message}`)); }, 2000), firstTick = setTimeout(() => this.tick().catch((e) => this.log(`[updates] ${e.message}`)), this.cfg.firstMs);
		const every = setInterval(() => this.tick().catch((e) => this.log(`[updates] ${e.message}`)), this.cfg.tickMs);
		first.unref(); firstTick.unref(); every.unref(); this.timers = [first, firstTick, every];
	}
	stop() { for (const t of this.timers) { clearTimeout(t); clearInterval(t); } this.timers = []; }
}
export { cmpVersion };

// the server's one call: build it, and start its timers only where an updater sidecar exists (a native install, a test instance: nothing runs)
export function startUpdates(opts, cfg = updatesConfig()) { const u = new Updates({ ...opts, cfg }); if (u.supported) u.startTimers(); return u; }
