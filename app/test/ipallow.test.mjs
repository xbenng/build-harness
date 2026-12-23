// lib/ipallow.mjs: the matcher behind ALLOW_IPS, DIRECT_ALLOW and REMOTE_ALLOW, and the boot check of their entries (public issue #113)
import test from 'node:test';
import assert from 'node:assert/strict';
import { ip4, allowed, entryProblem, listWarnings } from '../lib/ipallow.mjs';

test('ip4: dotted quads only, octets 0-255, IPv4-mapped IPv6 counts', () => {
	assert.equal(ip4('192.0.2.5'), 0xc0000205);
	assert.equal(ip4('::ffff:192.0.2.5'), 0xc0000205);
	assert.equal(ip4('::FFFF:192.0.2.5'), 0xc0000205);
	assert.equal(ip4('255.255.255.255'), 0xffffffff);
	for (const s of ['256.0.0.1', '192.0.2', '192.0.2.5.6', '1000.0.0.1', 'a.b.c.d', '', ' 192.0.2.5', '::1']) assert.equal(ip4(s), null, s);
});

// [entry, problem?, addresses it lets in, addresses it keeps out]
const table = [
	['192.0.2.0/24', false, ['192.0.2.0', '192.0.2.255', '::ffff:192.0.2.9'], ['192.0.3.1', '193.0.2.1']],
	['0.0.0.0/0', false, ['1.2.3.4', '203.0.113.9'], ['::1']],
	['192.0.2.7/32', false, ['192.0.2.7'], ['192.0.2.6', '192.0.2.8']],
	['192.0.2.7', false, ['192.0.2.7', '::ffff:192.0.2.7'], ['192.0.2.8']],
	['::ffff:192.0.2.7', false, ['192.0.2.7'], ['192.0.2.8']],
	['::ffff:192.0.2.0/24', false, ['192.0.2.200'], ['192.0.3.1']],
	['fd00::5', false, ['fd00::5'], ['fd00::6', '192.0.2.5']],
	// malformed: each matches nothing (before #113 the first read as /0, the second as /1)
	['192.0.2.0/', true, [], ['192.0.2.1', '1.2.3.4', '200.1.1.1']],
	['192.0.2.0/33', true, [], ['192.0.2.1', '192.200.0.1', '1.2.3.4']],
	['192.0.2.0/abc', true, [], ['192.0.2.0', '192.0.2.1']],
	['192.0.2.0/-1', true, [], ['192.0.2.1', '1.2.3.4']],
	['192.0.2.0/2 4', true, [], ['192.0.2.1', '192.5.5.5']],
	['192.0.2.0/24/8', true, [], ['192.0.2.1', '192.9.9.9']],
	['192.0.2.0 /24', true, [], ['192.0.2.1']],
	['192.0.2.0/0x18', true, [], ['192.0.2.1']],
	['192.0.2.0/1e1', true, [], ['192.0.2.1']],
	['300.0.1.0/24', true, [], ['44.0.1.5', '300.0.1.5']],
	['fd00::/8', true, [], ['fd00::5']],
	['localhost', true, [], ['127.0.0.1']],
	['192.0.2', true, [], ['192.0.2.0']],
];

test('allowed + entryProblem: the table', () => {
	for (const [e, bad, yes, no] of table) {
		assert.equal(Boolean(entryProblem(e)), bad, `entryProblem(${JSON.stringify(e)}) = ${JSON.stringify(entryProblem(e))}`);
		for (const a of yes) assert.equal(allowed(a, [e]), true, `${a} in ${e}`);
		for (const a of no) assert.equal(allowed(a, [e]), false, `${a} not in ${e}`);
	}
});

test('a list never gets wider than its good entries, and an empty list allows nobody', () => {
	assert.equal(allowed('1.2.3.4', []), false);
	assert.equal(allowed('1.2.3.4', ['192.0.2.0/', '192.0.0.0/33']), false);
	assert.equal(allowed('192.0.2.9', ['192.0.2.0/', '192.0.2.0/24']), true);
});

test('listWarnings: one line per bad entry naming the setting and the entry; nothing for good lists', () => {
	assert.deepEqual(listWarnings({ ALLOW_IPS: ['192.0.2.0/24', '198.51.100.0/24', '203.0.113.7'], DIRECT_ALLOW: ['172.29.88.1'], REMOTE_ALLOW: [] }), []);
	assert.deepEqual(listWarnings({ ALLOW_IPS: undefined }), []);
	const w = listWarnings({ ALLOW_IPS: ['192.0.2.0/24', '192.0.2.0/'], REMOTE_ALLOW: ['fd00::/8'] });
	assert.equal(w.length, 2);
	assert.match(w[0], /^\[allow-list\] ALLOW_IPS entry "192\.0\.2\.0\/" .*\/0 to \/32.*ignored/);
	assert.match(w[1], /REMOTE_ALLOW entry "fd00::\/8" is an IPv6 range/);
});
