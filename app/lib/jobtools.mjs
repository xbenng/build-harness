// Scheduled jobs for chats (issue #94), on build's in-process MCP server next to the turn tools:
//   jobs_list  every job: state, schedule, next and last run (the Jobs page's list)
//   job_get    one job's job.toml and its last runs
//   job_save   create or change a job. Checked as the Jobs page checks it (jobs.validate), then the person decides on an Approve / Deny
//              card before anything is written, the vault's two steps (lib/vaulttools.mjs): jobHook answers 'ask' with what the job
//              does, and the handler saves only for a tool_use_id the hook asked about (a denied call never runs). A scheduled run's
//              own chat may not save jobs.
// live.mgr.jobs is the jobs backend (server.mjs: lib/jobs-builtin.mjs, or lib/jobs.mjs for cjob); without it the tools say so.
import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { USER_NAME } from './site.mjs';

export const JOB_TOOLS = ['mcp__build__jobs_list', 'mcp__build__job_get', 'mcp__build__job_save'];
const text = (s, isError = false) => ({ ...(isError ? { isError: true } : {}), content: [{ type: 'text', text: s }] });
const out = (permissionDecision, permissionDecisionReason) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision, permissionDecisionReason } });
// TOML_MAX stays under the card's 20,000-character clip of the raw input (chat.mjs clipDeep), so the whole file is always on the card
const ASKED_KEPT = 50, TOML_MAX = 16_000;
const when = (s) => (s ? new Date(s * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : null);
const sched = (j) => (j.schedule?.length ? j.schedule.join(' + ') : j.manual ? 'manual only' : '?');

// one line per job, for jobs_list
export function jobLine(j) {
	const last = j.last ? `last run ${j.last.ok ? 'ok' : `failed (rc ${j.last.rc})`}` : 'never run';
	return [`${j.name}: ${j.status}`, `${j.type}`, sched(j), j.next ? `next ${when(j.next)}` : null, last, j.machine?.name ? `on ${j.machine.name}` : null, j.error ? `error: ${j.error}` : null, j.description || null].filter(Boolean).join(' · ');
}
// what the Approve card says: new or changed, and what the job will do
export function saveReason(name, job, known) {
	// whitespace runs collapsed, so padding cannot push the real tail of a command or prompt out of sight; a long one says it was cut
	const flat = (v, n) => { const t = String(v || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n)}… (${t.length} characters in all: read the whole job.toml on this card)` : t; };
	const env = job.env && typeof job.env === 'object' ? Object.keys(job.env) : [], tools = Array.isArray(job.allowed_tools) ? job.allowed_tools : [];
	const what = job.type === 'claude'
		? `starts a Claude chat${job.model ? ` (${job.model})` : ''}${job.account ? ` as profile ${job.account}` : ''}${job.permission_mode ? ` in ${job.permission_mode} mode` : ''}${job.untrusted_input === true ? ', guarded (untrusted input: only its allowed tools)' : job.untrusted_input === false ? ', NOT guarded (untrusted_input = false)' : ''}${job.prompt ? `, prompt: "${flat(job.prompt, 400)}"` : ''}${tools.length ? `; allowed tools ${tools.join(', ')}` : ''}`
		: `runs the command: ${flat(job.command, 600)}`;
	const s = Array.isArray(job.schedule) ? job.schedule.join(' + ') : job.schedule || 'manual only';
	return `${known ? 'Change' : 'Create'} scheduled job "${name}": ${what}; schedule ${s}${job.cwd ? `; in ${job.cwd}` : ''}${job.machine ? `; on ${job.machine}` : ''}${env.length ? `; env ${env.join(', ')}` : ''}${job.enabled === false ? '; disabled' : ''}.`;
}

export async function jobHook(live, input) {
	if (input.tool_name !== 'mcp__build__job_save') return null;
	const jobs = live.mgr?.jobs, ti = input.tool_input || {}, name = String(ti.name || ''), toml = String(ti.toml || '');
	if (!jobs) return out('deny', 'Scheduled jobs are not available on this server.');
	if (live.mgr?.store?.session?.(live.view.id)?.origin === 'job') return out('deny', `A scheduled run may not create or change jobs; only chats ${USER_NAME} started can.`);
	if (!toml.trim() || toml.length > TOML_MAX) return out('deny', 'job.toml is empty or too big.');
	let v; try { v = await jobs.validate(name, toml); } catch (e) { v = { ok: false, error: e.message }; }
	if (!v?.ok) return out('deny', `Not saved, the job does not check out: ${v?.error || 'unknown error'}. Fix it and call again.`);
	const known = await jobs.detail(name).then(() => true, () => false), reason = saveReason(name, v.job || {}, known);
	const asked = (live.jobAsked ||= new Set());
	if (input.tool_use_id) { asked.add(input.tool_use_id); if (asked.size > ASKED_KEPT) asked.delete(asked.values().next().value); live.dangerReasons?.set(input.tool_use_id, { reason }); }
	return out('ask', reason);
}

export function jobTools(live) {
	const none = () => text('Scheduled jobs are not available on this server.', true);
	return [
		tool('jobs_list', `List build's scheduled jobs: each one's state, schedule, next and last run, and where the job.toml files live (with the format). Use it before job_save to see the names and how existing jobs are written.`, {}, async () => {
			const jobs = live.mgr?.jobs; if (!jobs) return none();
			try { const l = await jobs.list(); return text([...(l.jobs || []).map(jobLine), '', l.help || ''].join('\n').trim() || 'No jobs yet.'); } catch (e) { return text(String(e.message || e), true); }
		}, { alwaysLoad: true }),
		tool('job_get', `One scheduled job: its job.toml, state and last runs (a short summary of each).`, {
			name: z.string().describe('The job name, as jobs_list shows it')
		}, async ({ name }) => {
			const jobs = live.mgr?.jobs; if (!jobs) return none();
			try {
				const d = await jobs.detail(String(name || ''));
				const runs = (d.runs || []).slice(0, 5).map((r) => `- ${new Date(r.start).toISOString().slice(0, 16)} ${r.ok ? 'ok' : `failed rc ${r.rc}`}${r.summary ? `: ${r.summary.slice(0, 300)}` : ''}`);
				return text([jobLine(d), d.tomlPath ? `file: ${d.tomlPath}` : null, '', '```toml', d.toml || '', '```', runs.length ? '\nLast runs:' : null, ...runs].filter((x) => x != null).join('\n'));
			} catch (e) { return text(String(e.message || e), true); }
		}, { alwaysLoad: true }),
		tool('job_save', `Create a scheduled job, or replace an existing job's job.toml (one step of undo is kept beside it). It is checked as the Jobs page checks it, then ${USER_NAME} approves or denies it on a card that shows what it does; nothing is written before that. Read jobs_list (format and examples) and, to change one, job_get first, and send the whole file.`, {
			name: z.string().describe('Job name: lowercase letters, digits and hyphens'),
			toml: z.string().describe('The whole job.toml')
		}, async ({ name, toml }, extra) => {
			const jobs = live.mgr?.jobs; if (!jobs) return none();
			const id = String(extra?._meta?.['claudecode/toolUseId'] || '');
			if (!id || !live.jobAsked?.delete(id)) return text(`Not saved: ${USER_NAME} was not asked about this call. Call job_save again; it asks them on a card.`, true);
			try { const r = await jobs.act(String(name), 'save', { toml: String(toml) }); return text(`Saved "${name}"${r?.sync ? `: ${r.sync}` : ''}.`); } catch (e) { return text(`Not saved: ${e.message || e}`, true); }
		}, { alwaysLoad: true }),
	];
}
