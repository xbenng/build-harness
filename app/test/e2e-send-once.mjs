// POST /api/sessions/:id/messages with a message id (#114): a repeat is answered with the first result and not delivered again;
// a malformed id is a 400; a request without an id is untouched. Usage: node app/test/e2e-send-once.mjs "$BASE" "$D/scratch" (a throwaway instance)
import assert from 'node:assert/strict';
const BASE = process.argv[2]; if (!BASE) { console.error('usage: e2e-send-once.mjs BASE'); process.exitCode = 2; }
else {
	const call = async (method, path, body) => { const r = await fetch(BASE + path, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
	const cwd = process.argv[3]; assert.ok(cwd, 'usage: e2e-send-once.mjs BASE "$D/scratch"');
	const made = await call('POST', '/api/sessions', { cwd, account: 'personal' }); assert.ok(made.status < 300, JSON.stringify(made.body));
	const id = made.body.id, url = `/api/sessions/${id}/messages`;
	const bad = await call('POST', url, { text: 'hello', cid: 'no spaces here' }); assert.equal(bad.status, 400, JSON.stringify(bad.body));
	const cid = 'e2e' + Date.now().toString(36) + 'abcdef';
	const [a, b] = await Promise.all([call('POST', url, { text: 'Reply with the single word ok.', cid }), call('POST', url, { text: 'Reply with the single word ok.', cid })]);
	assert.equal(a.status, 202, JSON.stringify(a.body)); assert.equal(b.status, 202, JSON.stringify(b.body));
	assert.equal([a.body.repeat, b.body.repeat].filter(Boolean).length, 1, `one of the two is the repeat: ${JSON.stringify([a.body, b.body])}`);
	const c = await call('POST', url, { text: 'Reply with the single word ok.', cid }); assert.equal(c.body.repeat, true, JSON.stringify(c.body));
	const d = await call('POST', url, { text: 'And once more, ok.' }); assert.equal(d.status, 202); assert.equal(d.body.repeat, undefined, 'no id: an ordinary send');
	await new Promise((r) => setTimeout(r, 1500));
	const st = await call('GET', `/api/sessions/${id}`); const q = st.body.queued || st.body.status?.queued || [];
	assert.ok(q.filter((m) => /single word ok/.test(m.text)).length <= 1, 'the repeated message is not queued twice');
	await call('POST', `/api/sessions/${id}/stop`).catch(() => {});
	console.log('e2e-send-once: ok', JSON.stringify({ first: a.body, second: b.body, third: c.body }));
}
