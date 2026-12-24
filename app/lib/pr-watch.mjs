// A GitHub pull request linked to a chat (lib/turntools.mjs watch_pr; borrowed from the Claude desktop app's PR linking, Thomas
// 2026-12-19): the chat shows a chip with its state and checks, and when it is merged or closed or its checks pass or fail, build
// sends a push and Claude hears it (ChatManager.noteFollow into the running turn; an idle chat gets a new turn). Polled through the
// GitHub REST API every few minutes with ETags (an unchanged answer costs no rate limit), until merged or closed; kept in the chat's
// store entry (meta.pr), so it carries on after a restart. A private repository needs a token: GITHUB_TOKEN_FILE (a file holding it,
// read at use, never in the environment).
import { promises as fsp } from 'node:fs';

const API = 'https://api.github.com';
const URL_RE = /^https:\/\/github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)\/pull\/(\d+)\b/;
const FINAL = new Set(['merged', 'closed']);

export const parsePrUrl = (url) => { const m = URL_RE.exec(String(url || '').trim()); return m ? { owner: m[1], repo: m[2], number: Number(m[3]), url: `https://github.com/${m[1]}/${m[2]}/pull/${m[3]}` } : null; };
// check runs → 'failing' | 'running' | 'passing' | null (none)
// Only the newest run of each check counts: when GitHub rebases a stack it starts a second set and cancels the first, and those
// cancelled duplicates (same name, same commit) are not a failure (2026-12-23, a false "failing checks" on #130).
export function checksOf(all) {
	if (!all?.length) return null;
	const last = new Map(); all.forEach((r, i) => { const k = r.name ?? `#${i}`, o = last.get(k); if (!o || (r.id ?? 0) > (o.id ?? 0)) last.set(k, r); });
	const runs = [...last.values()];
	if (runs.some((r) => ['failure', 'timed_out', 'cancelled', 'action_required', 'startup_failure'].includes(r.conclusion))) return 'failing';
	if (runs.some((r) => r.status !== 'completed')) return 'running';
	return 'passing';
}
// what changed between two states, in words, or null
export function changeOf(prev, next) {
	if (next.state !== prev.state && FINAL.has(next.state)) return next.state === 'merged' ? 'was merged' : 'was closed without merging';
	if (next.checks !== prev.checks && (next.checks === 'failing' || (next.checks === 'passing' && prev.checks))) return next.checks === 'failing' ? 'has failing checks' : 'checks passed';
	return null;
}

export class PrWatch {
	// chat: the ChatManager (store, view, noteFollow, notifyNow, pingFeed); tokenFile: GITHUB_TOKEN_FILE; fetch: tests
	constructor({ chat, tokenFile = '', intervalMs = 3 * 60_000, fetch = globalThis.fetch, log = (l) => console.log(`[pr-watch] ${l}`) }) {
		Object.assign(this, { chat, tokenFile, intervalMs, fetch, log });
		this.etags = new Map(); this.timer = null; this.busy = false;
	}
	start() { if (!this.timer) { this.timer = setInterval(() => void this.tick(), this.intervalMs); this.timer.unref?.(); } void this.tick(); return this; }
	stop() { clearInterval(this.timer); this.timer = null; }
	watching() { return Object.entries(this.chat.store.data.sessions || {}).filter(([, m]) => m?.pr && !FINAL.has(m.pr.state) && !m.archived).map(([id]) => id); }

	async watch(sid, url) {
		const p = parsePrUrl(url);
		if (!p) throw new Error('give a GitHub pull request URL, like https://github.com/owner/repo/pull/12');
		this.chat.store.upsertSession(sid, { pr: { ...p, state: null, checks: null, title: '', sha: '', at: Date.now() } });
		const st = await this.poll(sid).catch((e) => { throw new Error(`could not read ${p.owner}/${p.repo}#${p.number}: ${e.message}`); });
		this.start();
		return `Watching ${p.owner}/${p.repo}#${p.number} ("${st.title}"): ${st.state}${st.checks ? `, checks ${st.checks}` : ''}. The user gets a push and you get a note when it is merged or closed or its checks pass or fail.`;
	}
	async unwatch(sid) { this.chat.store.upsertSession(sid, { pr: null }); this.changed(sid); return 'Stopped watching; the chip is gone.'; }

	async tick() {
		if (this.busy) return; this.busy = true;
		try { for (const sid of this.watching()) await this.poll(sid).catch((e) => this.log(`${sid}: ${e.message}`)); } finally { this.busy = false; }
	}
	async get(path) {
		const token = this.tokenFile ? (await fsp.readFile(this.tokenFile, 'utf8').catch(() => '')).trim() : '';
		const headers = { accept: 'application/vnd.github+json', 'user-agent': 'build-harness', 'x-github-api-version': '2022-11-28', ...(token ? { authorization: `Bearer ${token}` } : {}) };
		const had = this.etags.get(path); if (had) headers['if-none-match'] = had.etag;
		const r = await this.fetch(API + path, { headers });
		if (r.status === 304 && had) return had.body;
		if (!r.ok) throw new Error(r.status === 404 ? 'not found (a private repository needs GITHUB_TOKEN_FILE)' : `GitHub answered ${r.status}`);
		const body = await r.json(), etag = r.headers.get('etag');
		if (etag) this.etags.set(path, { etag, body });
		return body;
	}
	// reads the pull request and its checks; tells the user and the chat what changed; returns the new state
	async poll(sid) {
		const meta = this.chat.store.session(sid), pr = meta?.pr; if (!pr) return null;
		const base = `/repos/${pr.owner}/${pr.repo}`, p = await this.get(`${base}/pulls/${pr.number}`);
		const state = p.merged_at ? 'merged' : p.state === 'closed' ? 'closed' : p.draft ? 'draft' : 'open';
		const sha = p.head?.sha || '', runs = sha && !FINAL.has(state) ? (await this.get(`${base}/commits/${sha}/check-runs?per_page=100`).catch(() => null))?.check_runs : null;
		const next = { ...pr, state, title: String(p.title || '').slice(0, 200), sha, checks: FINAL.has(state) ? pr.checks : checksOf(runs), at: Date.now() };
		const what = pr.state == null ? null : changeOf(pr, next); // the first read only sets the chip
		this.chat.store.upsertSession(sid, { pr: next });
		if (what || pr.state !== next.state || pr.checks !== next.checks) this.changed(sid);
		if (what) {
			const line = `Pull request ${pr.owner}/${pr.repo}#${pr.number} ("${next.title}") ${what}: ${pr.url}`;
			await this.chat.notifyNow?.(sid, { title: `PR #${pr.number} ${what}`, body: next.title }).catch(() => {});
			const v = await this.chat.view(sid).catch(() => null);
			// into the running turn; an idle chat gets a turn of its own, like a wake_me (Thomas, 2026-12-23: a chat can act on green by itself)
			const note = `[From build, watching this chat's pull request] ${line}`;
			if (v) await (v.live?.working || v.starting ? this.chat.noteFollow(v, null, { text: note }) : this.chat.message(v, { text: note, when: 'after', system: true, src: 'follow' })).catch(() => {});
		}
		return next;
	}
	changed(sid) { const v = this.chat.views?.get(sid); if (v) v.pushStatus(); this.chat.pingFeed?.(); }
}
