// hand_off (lib/handoff.mjs): the new chat and its first message, the links both ways, where it goes; and the page's card and header link
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ChatManager } from '../lib/chat.mjs';
import { Store } from '../lib/store.mjs';
import { handOff, handResult, whereTo } from '../lib/handoff.mjs';
import { turnTools, TURN_TOOLS } from '../lib/turntools.mjs';
import { injected } from '../public/js/injected.js';

const LAB = { id: 'lab-1', name: 'Lab PC', online: true };
const machineProjects = { machines: () => [LAB], list: () => [{ name: 'garden', path: '/home/lab/garden', machine: 'lab-1', machineName: 'Lab PC' }, { name: 'Home', path: '/home/lab', machine: 'lab-1', machineName: 'Lab PC' }],
	resolve: (n) => ({ local: null, 'lab pc': LAB, 'lab-1': LAB })[String(n).toLowerCase()] };
async function rig() {
	const dir = mkdtempSync(path.join(tmpdir(), 'hand-off-')), store = new Store(path.join(dir, 'meta.json'));
	const mgr = new ChatManager({ store, dataDir: path.join(dir, 'data'), warmCwd: dir, query: () => { throw new Error('no claude here'); } });
	const sent = []; mgr.message = async (v, m) => { sent.push({ id: v.id, ...m }); };
	mgr.machineProjects = machineProjects; mgr.pickerProjects = () => [{ name: 'Home', path: dir }, { name: 'garden', path: path.join(dir, 'garden') }];
	const v = await mgr.create({ cwd: dir }); store.upsertSession(v.id, { title: 'Plan the beds', model: 'opus', effort: 'high', mode: 'default' });
	return { dir, store, mgr, sent, v, live: { view: v, mgr }, done: () => { clearTimeout(store.timer); rmSync(dir, { recursive: true, force: true }); } };
}

test('a new chat starts with the summary, in the same place and with no more permission; each chat points at the other', async () => {
	const r = await rig();
	try {
		const out = await handOff(r.live, { summary: 'Goal: six beds. Left: the soil.' }), m = r.store.session(out.id);
		assert.notEqual(out.id, r.v.id); assert.equal(r.sent.length, 1); assert.equal(r.sent[0].id, out.id);
		const inj = injected(r.sent[0].text); assert.equal(inj.kind, 'chat', 'shown as another chat\'s message, not the user\'s'); assert.equal(inj.body, 'Goal: six beds. Left: the soil.');
		assert.ok(r.sent[0].text.includes(r.v.id) && r.sent[0].text.split('\n')[0].includes('Plan the beds'));
		assert.deepEqual([m.cwd, m.title, m.model, m.effort, m.mode], [r.dir, 'Plan the beds', 'opus', 'high', 'default']);
		assert.equal(m.handedFrom.id, r.v.id); assert.equal(r.store.session(r.v.id).handedTo.id, out.id);
		const nv = await r.mgr.view(out.id); assert.equal(nv.status().handedFrom.title, 'Plan the beds'); assert.ok(!('handedFrom' in r.v.status()));
	} finally { r.done(); }
});

test('refused before any chat exists: no summary, a missing folder, an offline machine', async () => {
	const r = await rig();
	try {
		const n = () => Object.keys(r.store.data.sessions).length, before = n();
		await assert.rejects(handOff(r.live, { summary: '  ' }), /summary is empty/);
		await assert.rejects(handOff(r.live, { summary: 'x', project: 'garden' })); // its folder was never made
		r.mgr.paired = { get: () => ({ id: 'lab-1', label: 'Lab PC', checkCwd: async () => { throw new Error('Lab PC is not reachable right now'); } }) };
		await assert.rejects(handOff(r.live, { summary: 'x', project: 'garden', machine: 'Lab PC' }), /not reachable/);
		assert.equal(n(), before); assert.equal(r.sent.length, 0); assert.equal(r.live.handing, false);
	} finally { r.done(); }
});

test('where it goes: here by default, a project on this machine, the same project on another, and back', () => {
	const mgr = { machineProjects, pickerProjects: () => [{ name: 'Home', path: '/home/me' }, { name: 'garden', path: '/home/me/garden' }, { name: 'shed', path: '/home/me/shed' }] };
	const here = { cwd: '/home/me/garden/deep', machine: 'local' }, there = { cwd: '/home/lab/garden', machine: 'lab-1' };
	assert.deepEqual(whereTo(mgr, here), here); assert.deepEqual(whereTo(mgr, there), there);
	assert.deepEqual(whereTo(mgr, here, { machine: 'local' }), here, 'its own machine by name: its own folder, not the project\'s top');
	assert.deepEqual(whereTo(mgr, here, { project: 'shed' }), { cwd: '/home/me/shed', machine: 'local' });
	assert.deepEqual(whereTo(mgr, { cwd: '/home/me/garden', machine: 'local' }, { machine: 'Lab PC' }), { cwd: '/home/lab/garden', machine: 'lab-1' });
	assert.deepEqual(whereTo(mgr, there, { machine: 'local' }), { cwd: '/home/me/garden', machine: 'local' });
	assert.deepEqual(whereTo(mgr, there, { project: 'Home' }), { cwd: '/home/lab', machine: 'lab-1' }, 'a project is looked up on the chat\'s own machine');
	assert.throws(() => whereTo(mgr, here, { project: 'shed', machine: 'Lab PC' }), /no project "shed"/); assert.throws(() => whereTo(mgr, here, { machine: 'Moon' }), /no machine "Moon"/);
});

test('the tool: always allowed, answers with the link for the card, and a refusal is an error for Claude', async () => {
	const r = await rig();
	try {
		assert.ok(TURN_TOOLS.includes('mcp__build__hand_off'));
		const t = turnTools(r.live).find((x) => x.name === 'hand_off'), ok = await t.handler({ summary: 'go on', title: 'Soil' });
		assert.ok(!ok.isError); assert.match(ok.content[0].text, /^<handoff>\{"id":"[0-9a-f-]{36}","title":"Soil"\}<\/handoff>\n.*end your turn/);
		const no = await t.handler({ summary: '' }); assert.equal(no.isError, true); assert.match(no.content[0].text, /Not handed off: summary is empty/);
	} finally { r.done(); }
});

test('the page: a card that links the new chat once the call answers, a refusal in words, and the way back in the header', async () => {
	const el = (tag, a, ...kids) => ({ tag, ...a, kids: kids.flat(Infinity).filter(Boolean), replaceChildren(...k) { this.kids = k; } });
	globalThis.__page = new Proxy({ h: el }, { get: (o, k) => o[k] || (() => null) });
	const src = readFileSync(new URL('../public/js/turn-cards.js', import.meta.url), 'utf8').replace(/import (\{[^}]*\}) from '\/js\/[^']*';/g, 'const $1 = globalThis.__page;');
	const { initTurnCards, handChip } = await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'));
	const text = (n) => (typeof n === 'string' ? n : (n?.kids || []).map(text).join('')), find = (n, tag) => (n?.tag === tag ? n : (n?.kids || []).map((k) => find(k, tag)).find(Boolean));
	const log = [], TC = initTurnCards({ append: (n) => { log.push(n); return n; }, S: {}, dock: () => null }), id = '00000000-0000-4000-8000-000000000009';
	assert.equal(TC.use({ name: 'mcp__build__hand_off', id: 't1', input: { summary: 'x' } }), true); assert.match(text(log[0]), /Handing off/);
	assert.equal(TC.result({ id: 't1', text: handResult({ id, title: 'Soil' }) }), true); assert.match(text(log[0]), /carries on in Soil/); assert.equal(find(log[0], 'a').href, '#/s/' + id);
	assert.equal(TC.result({ id: 't1', text: 'again' }), false, 'answered once');
	TC.use({ name: 'mcp__build__hand_off', id: 't2', input: {} }); TC.result({ id: 't2', isError: true, text: 'Not handed off: summary is empty' });
	assert.equal(text(log[1]), 'Not handed offsummary is empty'); assert.equal(find(log[1], 'a'), undefined);
	assert.equal(handChip(null), null); assert.equal(handChip({ id: 'javascript:1' }), null); assert.equal(handChip({ id, title: 'Plan' }).href, '#/s/' + id);
});
