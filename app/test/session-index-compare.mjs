// Read-only proof that SessionIndex rows equal the SDK's listSessions rows over the REAL transcripts of every account, plus timing and
// the longest event-loop block of each. Writes nothing. Usage: node test/session-index-compare.mjs  (ACCOUNTS as in the unit; default both)
import os from 'node:os';
process.env.ACCOUNTS ||= `personal:,work:${os.homedir()}/.claude-work`;
import { listSessions, getSessionInfo } from '@anthropic-ai/claude-agent-sdk';
const { ACCOUNTS, inAccount } = await import('../lib/chat.mjs');
const { SessionIndex } = await import('../lib/session-index.mjs');

const dirOf = (name) => ACCOUNTS.find((a) => a.name === name).dir || os.homedir() + '/.claude';
const idx = new SessionIndex({ configDir: dirOf, infoFor: (_a, id) => getSessionInfo(id) });
let worst = 0, last = performance.now();
const probe = setInterval(() => { const n = performance.now(); worst = Math.max(worst, n - last - 5); last = n; }, 5);
const timed = async (fn) => { worst = 0; last = performance.now(); const t = performance.now(); const r = await fn(); return { r, ms: Math.round(performance.now() - t), block: Math.round(worst) }; };

const oldRows = async (name) => inAccount(name, () => listSessions());
const newRows = async (name) => idx.rows(name, (fn) => inAccount(name, fn));
let bad = 0;
for (const a of ACCOUNTS) {
	const o = await timed(() => oldRows(a.name));
	const cold = await timed(() => newRows(a.name));
	const warm = await timed(() => newRows(a.name));
	console.log(`${a.name}: listSessions ${o.r.length} rows ${o.ms} ms (longest block ${o.block} ms); index cold ${cold.r.length} rows ${cold.ms} ms (block ${cold.block} ms); warm ${warm.r.length} rows ${warm.ms} ms (block ${warm.block} ms)`);
	for (const [label, rows] of [['cold', cold.r], ['warm', warm.r]]) {
		const om = new Map(o.r.map((s) => [s.sessionId, s])), nm = new Map(rows.map((s) => [s.sessionId, s]));
		const notNew = [...om.keys()].filter((k) => !nm.has(k)), notOld = [...nm.keys()].filter((k) => !om.has(k));
		const diff = [...om.keys()].filter((k) => nm.has(k) && JSON.stringify(om.get(k)) !== JSON.stringify(nm.get(k)));
		const order = o.r.map((s) => s.sessionId).join() === rows.map((s) => s.sessionId).join();
		console.log(`  ${label}: only in listSessions ${notNew.length}, only in index ${notOld.length}, differing rows ${diff.length}, same order ${order}`);
		for (const k of notNew.slice(0, 3)) console.log('    missing from index', JSON.stringify(om.get(k)).slice(0, 200));
		for (const k of notOld.slice(0, 3)) console.log('    extra in index', JSON.stringify(nm.get(k)).slice(0, 200));
		for (const k of diff.slice(0, 3)) console.log('    differs', JSON.stringify(om.get(k)).slice(0, 300), '\n        vs', JSON.stringify(nm.get(k)).slice(0, 300));
		bad += notNew.length + notOld.length + diff.length;
	}
}
clearInterval(probe);
console.log(bad ? `DIFFERENCES: ${bad}` : 'identical');
process.exit(bad ? 1 : 0);
