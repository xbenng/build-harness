// A chat started on a paired machine under another profile is moved to the profile its Claude login belongs to, and now says so in
// the chat, once (issue #41). node --test test/machine-profile-note.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { RemoteMachine } from '../lib/remote-machine.mjs';

const bind = (me, view) => RemoteMachine.prototype.bindAccount.call(me, view);
const machine = (profile) => ({ id: 'lab', label: 'Lab PC', profile, whoami: async () => ({ email: 'lab@example.com' }), folderFor: async () => null, keyOfView: new Map(), call: async () => null }); // no profile has its own Claude folder there (test/machine-profile-folder.test.mjs)
const chat = (account) => { const notes = []; return { account, payKey: 'x', notes, emit: (e) => notes.push(e) }; };

test('moved to the machine’s profile: a note in the chat naming both profiles, the machine and its login', async () => {
	const v = chat('personal'); await bind(machine('work'), v);
	assert.equal(v.account, 'work'); assert.equal(v.payKey, null);
	assert.equal(v.notes.length, 1); assert.equal(v.notes[0].t, 'note');
	assert.match(v.notes[0].text, /“work” profile, not “personal”/); assert.match(v.notes[0].text, /Lab PC is signed in to Claude as lab@example\.com/);
});
test('already that profile (a wake, or picked right): no note', async () => {
	const v = chat('work'); await bind(machine('work'), v); assert.equal(v.notes.length, 0);
});
test('a login no profile uses: the chat keeps its profile, its limits tracked on their own, no note', async () => {
	const v = chat('personal'); await bind(machine(null), v);
	assert.equal(v.account, 'personal'); assert.equal(v.payKey, 'account:lab@example.com'); assert.equal(v.notes.length, 0);
});
