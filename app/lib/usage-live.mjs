/* Live plan usage (Ben, 2026-12-19: "why does sometimes session usage not update? i've noticed that it doesn't update when the limit is hit").
   The sidebar's usage bars came only from /api/usage (Claude Code's plan-usage call, kept a minute), which the page asked at load, every
   10 minutes and on returning to the tab. Nothing told it when a chat hit a limit, so the bar sat on the last answer (David, 2026-12-17:
   "session 51%" under "Usage limit reached for the 5-hour window"); and that answer can lag a refusal by a while (lib/spares.mjs recheck).
   Every API call already carries a rate_limit_event with each window's utilization (Spares.seen) and a refusal marks the login until its
   reset (Spares.note), so:
   - overlay(): the plan's rows patched with what is newer: the last event's windows (when newer than the plan's answer) and a limit in force
     (that row at 100 % with the limit's reset time). /api/usage answers with it; Spares.recheck still reads the plain plan rows.
   - pushUsage(): the patched rows to every open page over the feed ({t:'usage', account, rows}), at once when a limit is hit, warned about or
     cleared, else at most once a minute while chats work and the numbers move. Profiles only: a spare's or another machine's login is not a
     profile's bar (after a failover the profile's own bar stays at 100 % from its limit record until it resets or is cleared early).
   - refreshUsage(): a turn that stopped on a limit asks the plan again (fresh) 30 s later and pushes that, at most once per 2 minutes per
     profile, for a refusal that came without a rate_limit_event. */
export const WINDOW_ROW = { five_hour: 'Current session', seven_day: 'Current week (all models)' };
export const WINDOW_MS = { five_hour: 5 * 3600_000, seven_day: 7 * 864e5 };
export const PUSH_EVERY_MS = 60_000, REFRESH_DELAY_MS = 30_000, REFRESH_EVERY_MS = 2 * 60_000;
const FAM_LABEL = { opus: 'opus', sonnet: 'sonnet', fable: 'fable', haiku: 'haiku' };
const order = (r) => (r.label === WINDOW_ROW.five_hour ? 0 : r.label === WINDOW_ROW.seven_day ? 1 : 2);

/* rows/at: the plan's answer (ChatManager.usage) and when it came; seen: Spares.d.seen[login] ({ at, windows: { five_hour: { percent,
   resetsAt } } }); limits: the login's limit records in force ([{ type, until, model? }], Spares.limitsOf). -> new rows (inputs untouched) */
export function overlay({ rows = [], at = 0, seen = null, limits = [], now = Date.now() } = {}) {
	const out = (rows || []).map((r) => ({ ...r }));
	const put = (label, percent, resetsAt, windowMs) => {
		const r = out.find((x) => x.label === label);
		if (r) { r.percent = percent; if (resetsAt) r.resetsAt = resetsAt; r.windowMs ||= windowMs; r.live = true; }
		else out.push({ label, percent, resetsAt: resetsAt || null, windowMs, live: true });
	};
	if (seen?.windows && (seen.at || 0) > (at || 0)) {
		for (const [k, w] of Object.entries(seen.windows)) {
			const label = WINDOW_ROW[k];
			if (!label || typeof w?.percent !== 'number' || !(w.resetsAt > now)) continue; // a window that has rolled over since: the plan knows better
			put(label, Math.min(100, Math.max(0, w.percent)), w.resetsAt, WINDOW_MS[k]);
		}
	}
	for (const l of limits || []) {
		if (!(l?.until > now)) continue;
		if (l.model) { // a model's own weekly cap: its row ("Current week (Fable)") is full
			const fam = FAM_LABEL[l.model] || String(l.model).toLowerCase();
			for (const r of out) if (r.label.startsWith('Current week (') && r.label.toLowerCase().includes(fam)) { r.percent = Math.max(100, r.percent); r.resetsAt = l.until; r.live = true; }
		} else if (WINDOW_ROW[l.type]) put(WINDOW_ROW[l.type], 100, l.until, WINDOW_MS[l.type]);
	}
	for (const r of out) if (r.percent > 100) r.percent = 100;
	return out.sort((a, b) => order(a) - order(b));
}

const isProfile = (accounts, login) => accounts.some((a) => a.name === login);
// what /api/usage answers for a profile: the plan's rows with the live overlay; the plan's own answer when there is nothing to add
export function liveUsage(mgr, account, u = mgr.usageKeptBy?.[account]) {
	const SP = mgr.spares, rows = overlay({ rows: u?.rows || [], at: u?.at || 0, seen: SP?.d?.seen?.[account], limits: SP?.limitsOf?.(account) || [] });
	if (!rows.length) return u || { rows: [], why: 'No usage known yet.' };
	return { ...(u || {}), rows, why: undefined };
}

// the patched rows to every open page; force: a limit was hit, warned about or cleared (no minute's wait)
export function pushUsage(mgr, login, { force = false, accounts = [] } = {}) {
	if (!login || !isProfile(accounts, login) || !mgr.feed) return false;
	const S = (mgr.usagePush ||= {}), p = (S[login] ||= { sig: '', at: 0, timer: null });
	const u = liveUsage(mgr, login); if (!u.rows?.length) return false;
	const sig = JSON.stringify(u.rows.map((r) => [r.label, r.percent, r.resetsAt]));
	if (sig === p.sig) return false;
	const wait = force ? 0 : p.at + PUSH_EVERY_MS - Date.now();
	if (wait > 0) { // moved within the minute: one push when it is up, with the numbers as they are then
		p.timer ||= setTimeout(() => { p.timer = null; pushUsage(mgr, login, { force: true, accounts }); }, wait);
		p.timer.unref?.();
		return false;
	}
	clearTimeout(p.timer); p.timer = null; p.sig = sig; p.at = Date.now();
	mgr.feed.send({ t: 'usage', account: login, rows: u.rows });
	return true;
}

// ask the plan again (fresh) a little after a limit stopped a turn, then push what it says
export function refreshUsage(mgr, account, { accounts = [], delay = REFRESH_DELAY_MS } = {}) {
	if (!isProfile(accounts, account)) return false;
	const R = (mgr.usageRefresh ||= {}), now = Date.now();
	if (R[account] && now - R[account] < REFRESH_EVERY_MS) return false;
	R[account] = now;
	setTimeout(() => {
		Promise.resolve(mgr.usage(account, { fresh: true })).then(() => pushUsage(mgr, account, { force: true, accounts }), () => {});
	}, delay).unref?.();
	return true;
}
