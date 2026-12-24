// Import of cjob run history into the built-in runner's layout (cjob migration lane 5, G12, 2026-12-01).
//   cjob:     <src>/<name>/runs/<LOCAL-time id>.{json,log}     (200 newest)
//   built-in: <data>/jobs-state/<name>/runs/<UTC id>.{json,log} (KEEP_RUNS newest)
// The ids differ (local vs UTC), so a plain copy sorts wrong around the zone offset and a DST night: each run is renamed
// from its record's `start` epoch. The record shapes are the same (ok, rc, trigger, start, duration, summary, log, cost_usd,
// turns, session_id), so a record is copied whole with `log` pointed at the new file and `imported: "cjob"` added.
// Pure of env and config: the CLI (app/tools/import-cjob-runs.mjs) passes the folders.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { KEEP_RUNS, stamp } from './job-exec.mjs';

export const RUN_ID = /^\d{8}-\d{6}$/;
const readJson = async (p) => { try { return JSON.parse(await fs.readFile(p, 'utf8')); } catch { return null; } }; // state-ok: cjob's own files, read only
const exists = (p) => fs.access(p).then(() => true, () => false);

// "20261130-041000" read as wall-clock time in the process's zone -> epoch ms (null if not an id)
export function localIdToMs(id) {
	const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/.exec(id);
	return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() : null;
}
// the UTC id for a cjob run: from the record's start (epoch seconds), else from the local-time id (warn)
export function utcIdFor(srcId, rec, warn = () => {}) {
	const s = Number(rec?.start);
	if (Number.isFinite(s) && s > 0) return stamp(Math.floor(s) * 1000);
	const ms = localIdToMs(srcId);
	if (ms == null) return null;
	warn(`${srcId}: record has no start; using the id as local time (process time zone)`);
	return stamp(ms);
}
async function ids(dir) {
	try { return (await fs.readdir(dir)).filter((f) => f.endsWith('.json') && RUN_ID.test(f.slice(0, -5))).map((f) => f.slice(0, -5)).sort(); } catch { return []; }
}

/* Import one job. src = cjob's state dir (holds <name>/runs), data = build's DATA_DIR. Returns counts.
   Never overwrites an existing run with the same id (a build record, or an earlier import); source untouched. */
export async function importJob(name, { src, data, dryRun = false, keep = KEEP_RUNS, warn = () => {} }) {
	const from = path.join(src, name, 'runs'), to = path.join(data, 'jobs-state', name, 'runs');
	const out = { name, target: to, found: 0, imported: 0, present: 0, skipped: 0, pruned: 0, kept: 0 };
	const have = new Set(await ids(to));
	const cands = new Map(); // utc id -> { srcId, rec }
	for (const srcId of await ids(from)) {
		out.found++;
		const rec = await readJson(path.join(from, `${srcId}.json`));
		if (!rec || typeof rec !== 'object') { warn(`${srcId}: unreadable record; skipped`); out.skipped++; continue; }
		const id = utcIdFor(srcId, rec, warn);
		if (!id) { out.skipped++; continue; }
		if (have.has(id)) { out.present++; continue; }
		if (cands.has(id)) { warn(`${srcId}: same second as ${cands.get(id).srcId}; skipped`); out.skipped++; continue; }
		cands.set(id, { srcId, rec });
	}
	// keep the newest `keep` of what is there plus what would come in; older candidates are not imported (and stay out on a rerun)
	const all = [...new Set([...have, ...cands.keys()])].sort();
	const keepSet = new Set(all.slice(Math.max(0, all.length - keep)));
	const drop = [...have].filter((i) => !keepSet.has(i));
	for (const [id, { srcId, rec }] of [...cands]) if (!keepSet.has(id)) { cands.delete(id); out.skipped++; }
	out.imported = cands.size; out.pruned = drop.length; out.kept = keepSet.size;
	if (dryRun) return out;
	if (cands.size) await fs.mkdir(to, { recursive: true });
	for (const [id, { srcId, rec }] of cands) {
		const logFrom = path.join(from, `${srcId}.log`), logTo = path.join(to, `${id}.log`);
		let mtime = null;
		if (await exists(logFrom)) { await fs.copyFile(logFrom, logTo); mtime = (await fs.stat(logFrom)).mtime; if (mtime) await fs.utimes(logTo, mtime, mtime); }
		else await fs.writeFile(logTo, '[imported from cjob: no log file]\n');
		const next = { ...rec, log: logTo, imported: 'cjob', imported_id: srcId };
		const tmp = path.join(to, `${id}.json.tmp`);
		await fs.writeFile(tmp, JSON.stringify(next, null, 1)); await fs.rename(tmp, path.join(to, `${id}.json`)); // json last: it marks the run done
	}
	for (const i of drop) await Promise.all([fs.rm(path.join(to, `${i}.json`), { force: true }), fs.rm(path.join(to, `${i}.log`), { force: true })]);
	return out;
}

export async function cjobJobs(src) {
	let ents = []; try { ents = await fs.readdir(src, { withFileTypes: true }); } catch {}
	const names = [];
	for (const e of ents) if (e.isDirectory() && await exists(path.join(src, e.name, 'runs'))) names.push(e.name);
	return names.sort();
}
export const summaryLine = (r, dryRun) => `${r.name} -> ${r.target}: ${r.found} cjob runs; ${dryRun ? 'would import' : 'imported'} ${r.imported}, already present ${r.present}, skipped ${r.skipped}, ${dryRun ? 'would prune' : 'pruned'} ${r.pruned}; ${r.kept} kept`;
