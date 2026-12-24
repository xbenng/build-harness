import { test } from 'node:test';
import assert from 'node:assert/strict';
import { baseEnv, taskTools } from '../lib/bootenv.mjs';
import { remoteEnv } from '../lib/remote-machine.mjs';

// Claude Code 2.1.339+ stops a headless run before it continues a session that another account or API key started (rolling out).
// build resumes chats under a spare login or an API key on purpose, so every child it starts carries the switch that turns the dialog off.
test('baseEnv() turns Claude Code\'s "session belongs to another account" stop off for every child', () => {
	assert.equal(baseEnv().CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG, '1');
});

test('taskTools(): a chat is offered the task tools the progress card is drawn from, on a paired machine too', () => {
	assert.equal(taskTools({}).CLAUDE_CODE_ENABLE_TODO_TOOLS, '1');
	assert.equal(remoteEnv(taskTools({ PATH: '/x' })).CLAUDE_CODE_ENABLE_TODO_TOOLS, '1');
});
