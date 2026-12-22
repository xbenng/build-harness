// A chat on a paired machine never runs a local model (issue #46): the local server is this computer's and the agent passes no API
// address or token to its claude. A local pick there runs on Claude's default, says so, and does not restart the process every
// message. node --test test/local-model-machine.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { noLocalThere, localMismatch } from '../lib/local-llm.mjs';

const cfg = { on: true, url: 'http://127.0.0.1:8080', models: [{ id: 'qwen', name: 'Local · Qwen' }], defaultModel: null, context: 65536 };
const view = (machine) => { const notes = []; return { machine, notes, emit: (e) => notes.push(e) }; };

test('a machine chat with a local pick runs on Claude’s default and says so', () => {
	const v = view('lab-pc-1a2b3c');
	assert.equal(noLocalThere(v, 'qwen', cfg), null);
	assert.equal(v.notes.length, 1); assert.match(v.notes[0].text, /Local · Qwen runs on this server only/);
});
test('a Claude model on a machine, and a local model here, are left alone', () => {
	const far = view('lab-pc-1a2b3c'), here = view('local'), none = view(undefined);
	assert.equal(noLocalThere(far, 'opus', cfg), 'opus'); assert.equal(noLocalThere(here, 'qwen', cfg), 'qwen'); assert.equal(noLocalThere(none, 'qwen', cfg), 'qwen');
	assert.equal(far.notes.length + here.notes.length + none.notes.length, 0);
});
test('no fresh process per message for a machine chat whose stored pick is local', () => {
	assert.equal(localMismatch({ view: { machine: 'lab-pc-1a2b3c' }, localModel: null }, 'qwen', cfg), false);
	assert.equal(localMismatch({ view: { machine: 'local' }, localModel: null }, 'qwen', cfg), true, 'here it switches servers as before');
});
