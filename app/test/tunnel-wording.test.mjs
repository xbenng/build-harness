// The desktop and remote tools mention tunnel machines only where the private `tunnel` command is set up and logged in (issue #33):
// on other installs the wording was noise, and chats looked for machines that are not there. node --test test/tunnel-wording.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { desktopTools } from '../lib/desktoptools.mjs';

const text = (tunnel) => {
	const live = { view: { id: 'x' }, mgr: { desktops: { tunnel, list: () => [] } } };
	const args = (t) => Object.values(t.inputSchema || {}).map((z) => z?.description || z?._def?.innerType?.description || '');
	return desktopTools(live).map((t) => [t.description, ...args(t)].join(' ')).join('\n');
};

test('no tunnel command: no tool says "tunnel"', () => {
	for (const tunnel of [undefined, { ok: false }, { ok: true, off: true }]) assert.doesNotMatch(text(tunnel), /tunnel/i, JSON.stringify(tunnel));
});
test('a working tunnel command: the tools explain tunnel machines', () => {
	const t = text({ ok: true, off: false });
	assert.match(t, /tunnel machines \(ids t-<name> in desktop_list/); assert.match(t, /tunnel machines with a desktop/); assert.match(t, /t-<name> for a tunnel machine/);
});
