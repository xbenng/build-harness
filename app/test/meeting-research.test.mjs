// The insight lookups' local research loop (lib/meeting-insights.mjs researchLocal) with a stub API client: no network, no model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { researchLocal, costOf, LOCAL_TURNS, LAST_TURN } from '../lib/meeting-insights.mjs';

const job = { q: 'How wide are the pins?', me: 'Sam', project: 'p', roots: [] };
const search = async () => ({ text: 'nothing yet' });
const stub = (answerOnLast) => {
	const reqs = [];
	return { reqs, messages: { create: async (req) => {
		reqs.push(structuredClone(req));
		const last = req.messages.at(-1).content, lastTurn = Array.isArray(last) && last.some((b) => b.type === 'text' && b.text === LAST_TURN);
		const use = answerOnLast && lastTurn ? { name: 'answer', input: { answer: '12 mm', source: { kind: 'notes', ref: '/n.md', label: 'n' }, confidence: 'high' } } : { name: 'search_notes', input: { query: 'pins', where: 'all' } };
		return { content: [{ type: 'tool_use', id: `t${reqs.length}`, ...use }], usage: { input_tokens: 100, output_tokens: 10 } };
	} } };
};

test('no turn forces a tool (a 400 on the 5.5 and 5.6 models); the last turn asks for the answer in words', async () => {
	const c = stub(true);
	const r = await researchLocal(job, { client: c, cfg: { model: 'claude-sonnet-5-6' }, search });
	assert.equal(r.answer, '12 mm');
	assert.equal(c.reqs.length, LOCAL_TURNS);
	for (const q of c.reqs) assert.deepEqual(q.tool_choice, { type: 'auto' });
	assert.equal(c.reqs.filter((q) => JSON.stringify(q.messages).includes(LAST_TURN)).length, 1, 'only the last request says it');
	assert.deepEqual(c.reqs.at(-1).tools, c.reqs[0].tools, 'same tools every turn (the cache prefix stays)');
});

test('a model that still does not answer on the last turn ends the lookup', async () => {
	await assert.rejects(researchLocal(job, { client: stub(false), cfg: { model: 'claude-sonnet-5-6' }, search }), /ran out of turns/);
});

test('cost estimates use the model family list prices', () => {
	const u = { in: 1e6, cacheRead: 1e6, out: 1e6, turns: 1 };
	const usd = (m) => Math.round(costOf(u, m).costUsd * 100) / 100;
	assert.equal(usd('claude-sonnet-5-6'), 12.1);
	assert.equal(usd('claude-opus-5-6'), 24.2);
	assert.equal(usd('claude-haiku-5-5'), 0.61);
	assert.equal(usd('claude-fable-5-2'), 48.2);
	assert.equal(usd('claude-sonnet-4-6'), 18.3);
	assert.equal(usd('something-new'), 12.1, 'unknown: current Sonnet prices');
	assert.deepEqual({ ...costOf(u, 'x'), costUsd: 0 }, { in: 2e6, out: 1e6, turns: 1, costUsd: 0 });
});
