// What the Desktop page calls desktops and computers (public/desktop/look.js; Ben, 2026-12-23), and the server's half of it (names,
// last used, rename: lib/desktop.mjs). node --test test/desk-look.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { computers, factsOf, isComputer, joinUser, kindOf, nameOf, span, splitUser, stateOf } from '../public/desktop/look.js';

const now = 1_800_000_000_000, MIN = 60_000;
const own = { id: '200', display: ':200', kind: 'own', label: 'Trip page', created: now - 90 * MIN, by: 'tool', width: 1280, height: 800 };
const rdp = { ...own, id: '201', display: ':201', label: 'RDP · office-pc', remote: { host: 'office-pc', protocol: 'rdp' } };
const tun = (n, more = {}) => ({ id: `t-${n}`, display: n, kind: 'tunnel', created: now, tunnel: { os: 'windows', ...more } });

test('a desktop is called by its name, and says its kind in a word', () => {
	assert.deepEqual([own, rdp, { ...own, label: null }, tun('pc'), { id: '130', display: ':130', kind: 'attach', label: 'Xvfb' }].map(nameOf), ['Trip page', 'office-pc', 'Desktop 200', 'pc', ':130 Xvfb']);
	assert.deepEqual([own, rdp, { ...rdp, remote: { host: 'm', protocol: 'vnc' } }, tun('pc')].map((d) => kindOf(d).word), ['Build desktop', 'RDP', 'VNC', 'Tunnel']);
	assert.equal(factsOf(own, now), ':200 · 1280 × 800 · started by Claude 1 h ago');
});
test('its state: Claude acting, watched, else idle since it was last used', () => {
	assert.deepEqual(stateOf({ ...own, agentAt: now - 5000, agentDid: 'clicked 1,2', viewers: 1 }, now), { dot: 'live', text: 'Claude clicked 1,2' });
	assert.equal(stateOf({ ...own, agentAt: now - 5000, agentDid: 'doing actions' }, now).text, 'Claude is working');
	assert.equal(stateOf({ ...own, viewers: 2 }, now).text, '2 watching');
	assert.deepEqual(stateOf({ ...own, seen: now - 40 * MIN }, now), { dot: 'idle', text: 'Idle 40 min' });
	assert.equal(stateOf({ ...own, seen: now - 1000 }, now).text, 'Just used');
	assert.deepEqual([span(59 * MIN), span(60 * MIN), span(47 * 60 * MIN), span(48 * 60 * MIN)], ['59 min', '1 h', '47 h', '2 days']);
});
test('computers: a PC on RDP and the tunnel is one row; the button follows what it needs', () => {
	const host = (name, login, more = {}) => ({ name, protocol: 'rdp', address: `${name}.x`, login, ...more });
	const rows = (list, hosts) => Object.fromEntries(computers(list, hosts).map((c) => [c.name, `${c.go} | ${c.state.text} | ${c.how}`]));
	assert.deepEqual(rows([own, tun('office-pc'), tun('garage')], [host('office-pc', 'refused', { tunnel: 't-office-pc' }), host('lab', 'refused'), host('new', 'missing'), host('mac', 'missing', { protocol: 'vnc' })]), {
		'office-pc': 'open | Online | Windows · RDP or tunnel', garage: 'open | Online | Windows · tunnel', lab: 'password | Password refused | Windows · RDP', new: 'password | No password yet | Windows · RDP', mac: 'connect | No password yet | VNC' });
	assert.equal(rows([rdp], [host('office-pc', 'ok')])['office-pc'], 'show | Open now | Windows · RDP');
	assert.deepEqual(computers([own, rdp], null), []);
	assert.ok(isComputer({ kind: 'machine', machine: { virtual: false } }) && !isComputer({ kind: 'machine', machine: { virtual: true } }) && !isComputer(rdp));
});
test('a Windows account in one box: domain\\user, both ways', () => {
	assert.deepEqual(splitUser('corp.example\\ben', 'rdp'), { domain: 'corp.example', user: 'ben' });
	assert.deepEqual(splitUser(' ben@corp.example ', 'rdp'), { domain: '', user: 'ben@corp.example' });
	assert.deepEqual(splitUser('ben', 'vnc'), { domain: '', user: 'ben' });
	for (const x of [{ protocol: 'rdp', domain: 'corp', user: 'ben' }, { protocol: 'rdp', domain: null, user: 'ben' }]) assert.deepEqual(splitUser(joinUser(x), 'rdp'), { domain: x.domain || '', user: 'ben' });
});
