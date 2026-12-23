#!/usr/bin/env node
/* push-relay admin, on the relay's host: talks to the admin API on 127.0.0.1:RELAY_ADMIN_PORT (default 8121).
     node cli.mjs stats | list | log
     node cli.mjs suspend|resume|revoke <instance id>
     node cli.mjs quota <instance id> alertsPerHour=60 devices=10 ... */
const PORT = Number(process.env.RELAY_ADMIN_PORT || 8121);
const [cmd, id, ...rest] = process.argv.slice(2);
const call = async (method, p, body) => {
	const r = await fetch(`http://127.0.0.1:${PORT}/admin/${p}`, { method, ...(body ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}) });
	const t = await r.text(); return { ok: r.ok, data: t ? JSON.parse(t) : null };
};
let r;
if (['stats', 'log'].includes(cmd)) r = await call('GET', cmd);
else if (cmd === 'list') r = await call('GET', 'instances');
else if (['suspend', 'resume', 'revoke'].includes(cmd) && id) r = await call('POST', `instances/${id}/${cmd}`, {});
else if (cmd === 'quota' && id) r = await call('POST', `instances/${id}/quota`, Object.fromEntries(rest.map((kv) => { const [k, v] = kv.split('='); return [k, Number(v)]; })));
else { console.log('usage: cli.mjs stats | list | log | suspend|resume|revoke <id> | quota <id> key=n ...'); process.exitCode = 2; }
if (r) {
	if (cmd === 'list' && r.ok) for (const i of r.data) console.log(`${i.id}  ${i.status.padEnd(9)} devices ${String(i.devices).padStart(3)}  alerts today ${String(i.alertsDay).padStart(4)}  since ${new Date(i.created).toISOString().slice(0, 10)}${i.quota ? '  quota ' + JSON.stringify(i.quota) : ''}`);
	else console.log(JSON.stringify(r.data, null, 1));
	if (!r.ok) process.exitCode = 1;
}
