// node --test app/test/vizplace.test.mjs: one name per place outside this machine (lib/vizplace.mjs, canonPlace/placeInfo/netPlace in lib/viz.mjs)
import test from 'node:test';
import assert from 'node:assert/strict';
import { placeOf, clusterPlaces, machineKey, domainOf } from '../lib/vizplace.mjs';
import { canonPlace, placeInfo, placeKeyOf, placesFor, netPlace, pathsOf } from '../lib/viz.mjs';

test('placeOf: a machine is one place however it was reached', () => {
	for (const x of ['winbox0142', 'winbox0142local', 'winbox0142.winboxes.internal', 'ben@winbox0142']) assert.equal(placeOf(x, 'machine').key, 'winbox0142', x);
	assert.equal(placeOf('mac-pro-lab.lan').key, 'mac-pro-lab');
	assert.equal(placeOf('mac-pro-lab.lan').kind, 'machine');
	assert.equal(placeOf('winbox0118.winboxes.internal').group, 'winbox');
	assert.equal(machineKey('srv100:22'), 'srv100');
});
test('placeOf: a site is one place, clustered by company', () => {
	assert.deepEqual(placeOf('https://www.office.com/launch', 'web'), { key: 'office.com', name: 'office.com', group: 'Microsoft', kind: 'web' });
	for (const x of ['teams.microsoft.com', 'teams.public.onecdn.static.microsoft', 'office.com']) assert.equal(placeOf(x).group, 'Microsoft', x);
	for (const x of ['mail.google.com', 'calendar.google.com', 'drive.google.com']) assert.equal(placeOf(x).group, 'Google', x);
	assert.equal(placeOf('Gmail', 'service').key, 'mail.google.com'); // a connector is the site it stands for
	assert.equal(placeOf('Microsoft 365', 'service').key, 'office.com');
	assert.equal(placeOf('Atlassian Rovo', 'service').group, 'Atlassian');
	assert.equal(placeOf('GitHub').key, 'github.com'); // the name siteName() shows
	assert.equal(placeOf('git@github.com', 'machine').key, 'github.com'); // a public host reached by ssh is still the site
	assert.equal(placeOf('order.example.com', 'web').group, 'example.com');
	assert.equal(domainOf('a.b.example.co.uk'), 'example.co.uk');
	assert.equal(placeOf('Web search').group, 'Search');
	assert.equal(placeOf('10.50.1.142').kind, 'lan');
	assert.equal(placeOf('8.8.8.8').kind, 'web');
});
test('clusterPlaces: a lone machine of its family goes under Machines; machines first', () => {
	const c = clusterPlaces(['mail.google.com', 'calendar.google.com', 'winbox0142', 'winbox0118', 'mac-pro-lab'].map((x) => placeOf(x)));
	assert.deepEqual([...c.keys()], ['Machines', 'winbox', 'Google']);
	assert.deepEqual(c.get('Machines').map((p) => p.key), ['mac-pro-lab']);
});
test('canonPlace: the old ways of writing a place become one path', () => {
	assert.equal(canonPlace('@web:www.office.com/launch'), '@web:office.com/launch');
	assert.equal(canonPlace('@winbox0142local:/Users/ben/x'), '@winbox0142:/Users/ben/x');
	assert.equal(canonPlace('@web:mac-pro-lab.lan/x'), '@mac-pro-lab:x'); // a "site" on the LAN is a machine
	assert.equal(canonPlace('@web:search'), '@web:search');
	assert.equal(canonPlace('@mac:Users/ben/x'), '@mac:Users/ben/x');
	assert.equal(canonPlace('/home/user/x'), '/home/user/x');
	// a connector of a known site is that site; once seen as an MCP server, an unknown one stays a service
	pathsOf('mcp__claude_ai_Gmail__search_threads', { query: 'x' });
	assert.equal(canonPlace('@Gmail:search_threads'), '@web:mail.google.com/search_threads');
	pathsOf('mcp__buildctl__dispatch', {});
	assert.equal(canonPlace('@buildctl:dispatch'), '@buildctl:dispatch');
});
test('placeInfo: the web region holds sites and known companies\' connectors; the rest is elsewhere', () => {
	assert.deepEqual(placeInfo('web:mail.google.com'), { name: 'mail.google.com', group: 'Google', kind: 'web', web: true });
	assert.equal(placeInfo('web:search').name, 'Web search');
	assert.equal(placeInfo('at:winbox0142').web, false);
	pathsOf('mcp__claude_ai_Atlassian__getJiraIssue', {});
	assert.deepEqual(placeInfo('at:Atlassian'), { name: 'Atlassian', group: 'Atlassian', kind: 'service', web: true });
	pathsOf('mcp__apple-messages__send', {});
	assert.equal(placeInfo('at:buildctl').group, 'Services');
	assert.equal(placeKeyOf('@web:office.com/x'), 'web:office.com');
	assert.deepEqual(Object.keys(placesFor(['@web:office.com/a', '@web:office.com/b', '/x', '@srv100:/etc'])), ['web:office.com', 'at:srv100']);
});
test('netPlace: every call that reaches out has a place on the map', () => {
	assert.equal(netPlace({ url: 'https://github.com/anthropics/x/pull/3', what: 'gh pr view' }), '@web:github.com/anthropics');
	assert.equal(netPlace({ url: 'https://www.npmjs.com/package/left-pad', page: true }), '@web:npmjs.com/package');
	assert.equal(netPlace({ host: 'Web search', search: true, url: 'https://duckduckgo.com/?q=x' }), '@web:search');
	assert.equal(netPlace({ host: 'winbox0142local', machine: true }), '@winbox0142:');
	assert.equal(netPlace({ git: true }), null); // a git remote not looked up yet has no place
	assert.equal(netPlace({ host: 'github.com', what: 'git push origin' }), '@web:github.com'); // the place, never the command's words
	assert.equal(netPlace({ host: 'localhost', what: 'curl' }), null);
});
test('canonPlace: a connector is a service even before any call to it (history after a restart); localhost is no place', () => {
	assert.equal(canonPlace('@Linear:list_issues'), '@web:linear.app/list_issues');
	assert.equal(canonPlace('@Zoom for Claude:x'), '@Zoom for Claude:x');
	assert.equal(canonPlace('@web:localhost:3000/x'), null);
	assert.deepEqual(pathsOf('WebFetch', { url: 'http://localhost:3000/x' }), []);
	// an ssh target is a machine whatever its capitals
	assert.deepEqual(pathsOf('Bash', { command: 'ssh Bens-MacBook-Pro "cat /Users/ben/x"' }, '/w').map((x) => x.path), ['@bens-macbook-pro:Users/ben/x']);
});
