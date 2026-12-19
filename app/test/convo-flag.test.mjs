// One flag for conversation mode (Ben, 2026-11-19: "consolidate voice and conversation", "prompts and flags", "deprecate voice
// only mode"): the store turns an old `voice: true` chat into `convo: true`, the voice page / Shortcut make chats with convo on,
// and the Shortcut follows the chat last talked to in conversation mode. No server, no Claude.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../lib/store.mjs';
import { Voice } from '../lib/voice.mjs';
import { kindOf } from '../lib/prompts.mjs';

test('store: an old voice chat becomes a chat with conversation mode on, and is saved that way', async () => {
	const d = mkdtempSync(join(tmpdir(), 'convo-')), f = join(d, 'meta.json');
	writeFileSync(f, JSON.stringify({ sessions: { a: { voice: true, title: 'v' }, b: { convo: true }, c: { title: 'plain' } } }));
	const s = new Store(f);
	assert.deepEqual(s.session('a'), { title: 'v', convo: true }); assert.equal(kindOf(s.session('a')), 'convo');
	assert.equal(s.session('b').convo, true); assert.equal(s.session('c').convo, undefined);
	await new Promise((r) => setTimeout(r, 400));
	assert.equal(JSON.parse(readFileSync(f, 'utf8')).sessions.a.voice, undefined);
	rmSync(d, { recursive: true, force: true });
});

test('voice page / Shortcut: a new conversation is an ordinary chat with conversation mode on; a named chat must have it on', async () => {
	const metas = {}, views = {};
	const store = { session: (id) => metas[id], upsertSession: (id, m) => Object.assign((metas[id] ||= {}), m) };
	const chat = { create: async () => { const v = { id: 'n1' }; views.n1 = v; return v; }, view: async (id) => views[id] || null };
	const d = mkdtempSync(join(tmpdir(), 'convo-'));
	const voice = new Voice({ chat, store, file: join(d, 'voice.json'), account: 'personal', projects: () => [] });
	const v = await voice.session({ fresh: true });
	assert.equal(metas[v.id].convo, true); assert.equal(metas[v.id].voice, undefined);
	views.x = { id: 'x' }; metas.x = { convo: false };
	assert.equal((await voice.session({ id: 'x' })).id === 'x', false, 'a chat with conversation mode off is not taken over');
	metas.x.convo = true;
	assert.equal((await voice.session({ id: 'x' })).id, 'x');
	await voice.decisions.ready; await voice.audio.use; await voice.decisions.idle(); // Voice's background mkdir and writes land before the rm (ENOTEMPTY otherwise)
	rmSync(d, { recursive: true, force: true });
});
