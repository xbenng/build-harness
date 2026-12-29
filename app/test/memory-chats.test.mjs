// node --test test/memory-chats.test.mjs — which chats the Projects page lists for a folder (public/js/memory.js folderChats): this server's
// folders by profile and exact path; a paired machine's folder (m:<id>) by machine, under its last name, a Windows path in any case or slash.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

// the page module imports from /js/: lift the two pure helpers out of it
const page = await fs.readFile(new URL('../public/js/memory.js', import.meta.url), 'utf8');
const lift = (from, to) => page.slice(page.indexOf(from), page.indexOf(to, page.indexOf(from)));
const { folderChats } = new Function(`${lift('const onMachine =', '\n')}\n${lift('export function folderChats', 'async function loadChats').replace(/export /g, '')}; return { folderChats };`)();

test('this server\'s folder: its profile, the exact path, chats on no machine', () => {
	const f = folderChats({ account: 'personal', path: '/home/u/projects/app', project: 'app' });
	assert.deepEqual([f.project, f.account], ['app', 'personal']);
	assert.equal(f.keep({ cwd: '/home/u/projects/app' }), true);
	assert.equal(f.keep({ cwd: '/home/u/projects/App' }), false, 'a POSIX path is matched exactly');
	assert.equal(f.keep({ cwd: '/home/u/projects/app', machine: 'pc1' }), false, 'the same path on a paired machine is another folder');
	assert.equal(folderChats({ account: 'personal', path: null, project: null }), null, 'a folder with no known path lists nothing');
});

test('a paired machine\'s Windows folder: every profile, that machine, any case or slash', () => {
	const f = folderChats({ account: 'm:pc1', path: 'C:\\Users\\A Person\\Dropbox\\Projects\\VanConversion', project: null });
	assert.deepEqual([f.project, f.account], ['VanConversion', ''], 'the last name, as the session list files it; no profile filter');
	for (const cwd of ['C:\\Users\\A Person\\Dropbox\\Projects\\VanConversion', 'c:\\users\\a person\\dropbox\\projects\\vanconversion', 'C:/Users/A Person/Dropbox/Projects/VanConversion/'])
		assert.equal(f.keep({ cwd, machine: 'pc1', account: 'personal' }), true, cwd);
	assert.equal(f.keep({ cwd: 'C:\\Users\\A Person\\Dropbox\\Projects\\VanConversion', machine: 'pc2' }), false, 'another machine');
	assert.equal(f.keep({ cwd: 'C:\\Users\\A Person\\Dropbox\\Projects\\VanConversion' }), false, 'not on this server');
	assert.equal(f.keep({ cwd: 'C:\\Users\\A Person\\Dropbox\\Projects\\VanConversion2', machine: 'pc1' }), false);
});

test('a paired machine\'s POSIX folder: that machine, the exact path', () => {
	const f = folderChats({ account: 'm:mac1', path: '/Users/a/Library/CloudStorage/Dropbox/Projects/VanConversion', project: 'something-else' });
	assert.equal(f.project, 'VanConversion');
	assert.equal(f.keep({ cwd: '/Users/a/Library/CloudStorage/Dropbox/Projects/VanConversion', machine: 'mac1' }), true);
	assert.equal(f.keep({ cwd: '/Users/a/Library/CloudStorage/Dropbox/Projects/vanconversion', machine: 'mac1' }), false);
});
