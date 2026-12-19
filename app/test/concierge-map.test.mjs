// The concierge's map of machines and projects (lib/concierge-map.mjs) and send's project lookup across machines (tools/build-mcp.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { whereText, whereNote } from '../lib/concierge-map.mjs';
import { findMachineProject } from '../tools/build-mcp.mjs';

const machines = [{ id: 'lab-pc-1a2b3c', name: 'Lab PC', online: true, profile: 'work' }, { id: 'gaming-pc-3282d0', name: 'gaming-pc', online: false, email: 'me@example.com' }];
const fakeChat = (rows, concierge = true) => ({
	machineProjects: { machines: () => machines, list: () => [{ name: 'Home', path: '/home/lab', machine: 'lab-pc-1a2b3c' }, { name: 'firmware', path: '/home/lab/projects/firmware', machine: 'lab-pc-1a2b3c' }] },
	newMachineFor: async (a) => (a === 'work' ? 'lab-pc-1a2b3c' : 'local'),
	list: async () => rows,
	store: { session: () => ({ concierge }) },
});

test('the map names each machine with its state and account, the default machines, and each machine\'s projects by last use', async () => {
	const t = await whereText(fakeChat([
		{ project: 'build-harness', account: 'work', last: 3 },
		{ project: 'notes', account: 'personal', last: 2 },
		{ project: 'firmware', machine: 'lab-pc-1a2b3c', account: 'work', last: 1 },
	]));
	assert.match(t, /Machines: this computer \(where build itself runs\); Lab PC \(online, work account\); gaming-pc \(offline, signed in as me@example\.com, not one of build's profiles\)\./);
	assert.match(t, /New chats start on: personal → this computer[;.]/); // the profiles are the test environment's ACCOUNTS (personal alone here)
	assert.match(t, /- this computer: build-harness \[work\], notes \[personal\], Home, Scratch/);
	assert.match(t, /- Lab PC: firmware \[work\], Home/);
	assert.match(t, /A machine name is never a project/);
});

test('the note goes to the concierge only, and again only when the map changed for this process', async () => {
	const rows = [{ project: 'build-harness', account: 'work', last: 1 }], chat = fakeChat(rows), live = {}, note = whereNote(chat);
	assert.match(await note({ id: 'c' }, live), /^<system-reminder>Where things are/);
	assert.equal(await note({ id: 'c' }, live), '', 'unchanged: not repeated');
	rows.push({ project: 'new-thing', account: 'work', last: 2 });
	assert.match(await note({ id: 'c' }, live), /new-thing/);
	assert.match(await note({ id: 'c' }, {}), /Where things are/, 'a new process gets it again');
	assert.equal(await whereNote(fakeChat(rows, false))({ id: 'x' }, {}), '', 'not the concierge: nothing');
});

test('send: a machine given as the project says so; a project not found lists every machine\'s projects and points to "auto"', () => {
	const all = { projects: [{ name: 'Home', path: '/home/me' }, { name: 'build-harness', path: '/home/me/projects/build-harness' }], machines, machineProjects: [{ name: 'Home', path: '/home/lab', machine: 'lab-pc-1a2b3c', machineName: 'Lab PC' }, { name: 'firmware', path: '/home/lab/projects/firmware', machine: 'lab-pc-1a2b3c', machineName: 'Lab PC' }] };
	assert.throws(() => findMachineProject(all, 'lab pc'), /"lab pc" is a machine, not a project: pass machine: "Lab PC" with project "Home" or one of its projects \(Home, firmware\)/);
	assert.throws(() => findMachineProject(all, 'nope'), (e) => /Projects: Home, build-harness, Home \(on Lab PC\), firmware \(on Lab PC\)\. Or send to "auto"/.test(e.message));
	assert.throws(() => findMachineProject(all, 'nope', 'Lab PC'), /firmware \(on Lab PC\)/, 'looked on one machine: still lists all of them');
	assert.deepEqual([findMachineProject(all, 'firmware').path, findMachineProject(all, 'firmware').machine], ['/home/lab/projects/firmware', 'lab-pc-1a2b3c']);
	assert.equal(findMachineProject(all, 'build-harness').machine, 'local');
});
