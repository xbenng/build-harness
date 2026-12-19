// The permission mode new chats start in (lib/new-mode.mjs; ChatManager.create).
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { putNewMode, newModeOf } from '../lib/new-mode.mjs';

test('the setting: validated, applied at once, Run freely means build\'s default (nothing stored on chats)', () => {
	const P = {}, ev = {}, chat = {};
	assert.equal(putNewMode(P, {}, ev, chat), false);
	assert.throws(() => putNewMode(P, { newMode: 'yolo' }, ev, chat), /newMode is one of/);
	putNewMode(P, { newMode: 'acceptEdits' }, ev, chat);
	assert.deepEqual([P.newMode, ev.newMode, chat.newMode], ['acceptEdits', 'acceptEdits', 'acceptEdits']);
	putNewMode(P, { newMode: 'bypassPermissions' }, ev, chat);
	assert.equal(chat.newMode, null);
	assert.equal(newModeOf({ newMode: 'plan' }), 'plan'); assert.equal(newModeOf({}), null); assert.equal(newModeOf({ newMode: 'nope' }), null);
});

test('a new chat starts in the chosen mode; a mode given for that chat (a side chat) wins; unset leaves build\'s default', async () => {
	const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'new-mode-'));
	const { ChatManager } = await import('../lib/chat.mjs');
	const { Store } = await import('../lib/store.mjs');
	try {
		const store = new Store(path.join(root, 'meta.json'));
		const mgr = new ChatManager({ store, dataDir: path.join(root, 'data'), warmCwd: root, query: () => { throw new Error('no claude here'); } });
		mgr.newMode = 'acceptEdits';
		const a = await mgr.create({ cwd: root });
		assert.equal(store.session(a.id).mode, 'acceptEdits');
		const b = await mgr.create({ cwd: root, meta: { mode: 'plan' } });
		assert.equal(store.session(b.id).mode, 'plan');
		mgr.newMode = null;
		const c = await mgr.create({ cwd: root });
		assert.equal(store.session(c.id).mode, undefined, 'nothing stored: the chat runs freely (Live defaults to bypassPermissions)');
	} finally { await fsp.rm(root, { recursive: true, force: true }); }
});
