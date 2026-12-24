// The local TLS root for phones (lib/local-ca.mjs) and the PC-side "no phone can reach build" check (lib/remote-access.mjs pairBlocker);
// docs/features/remote-access.md "One-tap certificate". The fetch from a real Caddy is e2e-remote-lan.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRoot, localCa, mobileconfig, CA_PATH, PROFILE_PATH } from '../lib/local-ca.mjs';
import { pairBlocker, OPEN_REMOTE } from '../lib/remote-access.mjs';

// a throwaway P-256 CA (CN=Test Local Authority) and a leaf (CA:FALSE), public certificates only; made with openssl for this test
const CA = '-----BEGIN CERTIFICATE-----\n' + // secret-scan:fake: a public test certificate
`MIIBdDCCARqgAwIBAgIUfkvKxIcoaPhwm+o+VR3JcBQSJZEwCgYIKoZIzj0EAwIw
HzEdMBsGA1UEAwwUVGVzdCBMb2NhbCBBdXRob3JpdHkwIBcNMjYxMjE3MDU0MzAy
WhgPMjEyNjExMjMwNTQzMDJaMB8xHTAbBgNVBAMMFFRlc3QgTG9jYWwgQXV0aG9y
aXR5MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEZ7SAz4Lgi7o+oW3sf5P0yAP1
RsRXpLTu3zjQraZ7He71TfXsfd5wO3Q1GtNFy+9zFW7GL/jcy5SULslHnbKUxKMy
MDAwHQYDVR0OBBYEFFCy11W6Zwe8nn4FF81/xGD6LrAOMA8GA1UdEwEB/wQFMAMB
Af8wCgYIKoZIzj0EAwIDSAAwRQIgE+135mvu19ZkjMpaXfbCrQiufjaass6W806F
Bb94Zd0CIQDfgJU8mLZidCHY15mG5DGYLG9Y7zYXLDf6yZ5FrCuQvw==
-----END CERTIFICATE-----
`;
const LEAF = '-----BEGIN CERTIFICATE-----\n' + // secret-scan:fake: a public test certificate
`MIIBTzCB96ADAgECAhQJ03wvzyADDVRWjb/M1W9Z3EjcNjAKBggqhkjOPQQDAjAP
MQ0wCwYDVQQDDARsZWFmMCAXDTI2MTIxNzA1NDMwMloYDzIxMjYxMTIzMDU0MzAy
WjAPMQ0wCwYDVQQDDARsZWFmMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEjBRB
MspB1bLzcgmIVgsdRc8oJKePCcaxOHwuocMxuWK+liaP7GG4nKcMzKa+kILKSLQK
4cwu2tL2AuSu9wofZ6MvMC0wHQYDVR0OBBYEFKNxnnp8zaxOJT1Nt03kcXTZp7R/
MAwGA1UdEwEB/wQCMAAwCgYIKoZIzj0EAwIDRwAwRAIgFA2Xh80j/J+NygyMo/Cp
V6lcKTA0Ae1HJRsifrQRB5MCIDIMORerCtmyVgJHwfNKMtdF70efxEFoHbFjpX3n
QJJi
-----END CERTIFICATE-----
`;
const FP = 'AF:8D:CA:A9:53:26:2F:00:BE:FE:6A:B8:27:2C:03:E7:61:B0:DE:B8:4E:17:D2:B5:DD:15:2B:22:06:D2:80:C4'; // openssl x509 -fingerprint -sha256

test('parseRoot: a CA certificate gives its DER, SHA-256 fingerprint (as phones show it), subject and expiry; anything else is null', () => {
	const r = parseRoot(CA);
	assert.equal(r.fingerprint, FP);
	assert.equal(r.subject, 'CN=Test Local Authority');
	assert.ok(r.notAfter > Date.parse('2100-01-01'));
	assert.equal(parseRoot(r.pem).fingerprint, FP, 'the normalised PEM is the same certificate');
	assert.equal(parseRoot(`junk before\r\n${CA.replace(/\n/g, '\r\n')}`).fingerprint, FP, 'CRLF and text around it');
	assert.equal(parseRoot(LEAF), null, 'not a CA: never offered for a phone to trust');
	for (const bad of ['', 'hello', '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----', '<html>not a cert</html>', null]) assert.equal(parseRoot(bad), null, String(bad));
});

test('localCa: off without an https origin and a host; one fetch at a time; a good answer kept, a miss retried sooner', async () => {
	assert.equal(localCa({ origin: '', host: 'pc' }).on, false);
	assert.equal(localCa({ origin: 'https://172.29.88.250', host: '' }).on, false);
	assert.equal(localCa({ origin: 'http://172.29.88.250', host: 'pc' }).on, false, 'plain http is never asked');
	assert.equal(await localCa({ origin: '', host: '' }).get(), null);
	let t = 1000, calls = [], answer = parseRoot(CA);
	const fetch = async (o) => { calls.push(o); await new Promise((r) => setTimeout(r, 5)); return answer; };
	const c = localCa({ origin: 'https://172.29.88.250', host: 'pc.local', fetch, now: () => t, okMs: 600_000, missMs: 30_000 });
	const [a, b] = await Promise.all([c.get(), c.get()]);
	assert.equal(calls.length, 1, 'two callers at once share one request'); assert.equal(a, b);
	assert.deepEqual(calls[0], { proxy: '172.29.88.250', host: 'pc.local', port: 443 });
	t += 599_000; await c.get(); assert.equal(calls.length, 1, 'kept 10 minutes');
	t += 2000; answer = null; assert.equal(await c.get(), null); assert.equal(calls.length, 2, 'asked again after 10 minutes');
	t += 29_000; await c.get(); assert.equal(calls.length, 2, 'a miss is kept 30 s');
	t += 2000; answer = parseRoot(CA); assert.equal((await c.get()).fingerprint, FP); assert.equal(calls.length, 3);
	const ported = []; await localCa({ origin: 'https://127.0.0.1:18443', host: 'pc.test', fetch: async (o) => { ported.push(o); throw new Error('down'); } }).get();
	assert.deepEqual(ported[0], { proxy: '127.0.0.1', host: 'pc.test', port: 18443 }, 'LOCAL_CA_ORIGIN port; a throwing fetch is a miss');
});

test('mobileconfig: an Apple profile with the root as com.apple.security.root, stable identifiers, escaped label', () => {
	const ca = parseRoot(CA), x = mobileconfig(ca, { label: 'pc<&>"x' });
	assert.match(x, /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<!DOCTYPE plist/);
	assert.ok(x.includes(`<data>${ca.der.toString('base64')}</data>`));
	assert.ok(x.includes('<string>com.apple.security.root</string>') && x.includes('<string>Configuration</string>'));
	assert.ok(x.includes('pc&lt;&amp;&gt;&quot;x local certificate') && !x.includes('pc<&>'), 'the label is escaped');
	assert.ok(x.includes(FP), 'the fingerprint is in the description, to compare with the PC');
	assert.ok(x.includes('<string>Test Local Authority</string>'), 'the certificate payload is named by its CN, as Certificate Trust Settings lists it');
	assert.equal(x, mobileconfig(ca, { label: 'pc<&>"x' }), 'same certificate, same profile (installing twice replaces it)');
	const uuids = [...x.matchAll(/<key>PayloadUUID<\/key>\s*<string>([^<]+)<\/string>/g)].map((m) => m[1]);
	assert.equal(uuids.length, 2); assert.notEqual(uuids[0], uuids[1]);
	for (const u of uuids) assert.match(u, /^[0-9A-F]{8}-[0-9A-F]{4}-4[0-9A-F]{3}-A[0-9A-F]{3}-[0-9A-F]{12}$/);
	assert.ok(!/PRIVATE KEY/.test(x));
});

test('OPEN_REMOTE: the iPhone profile is open to an unpaired phone, nothing like it is', () => {
	assert.ok(OPEN_REMOTE.test(PROFILE_PATH));
	for (const p of ['/pair/build-local-ca.mobileconfig/', '/pair/x.mobileconfig', '/pair/build-local-ca.mobileconfig.js', '/build-local-ca.mobileconfig']) assert.ok(!OPEN_REMOTE.test(p), p);
	assert.ok(OPEN_REMOTE.test('/pair/sw-probe.js'), 'the trust probe is a pairing-page script like the others');
	assert.equal(CA_PATH, '/pair/build-local-ca.crt', 'the path docker/Caddyfile.lan serves (Caddy answers it, never build)');
});

test('pairBlocker: says why no phone can reach build, from config only', () => {
	assert.equal(pairBlocker({ inDocker: true, bind: '0.0.0.0' }), null);
	assert.equal(pairBlocker({ inDocker: true, bind: '192.168.1.20' }), null);
	for (const bind of ['', '127.0.0.1', '127.0.0.5', '::1', 'localhost']) {
		const b = pairBlocker({ inDocker: true, bind });
		assert.ok(b?.why && /-Access lan/.test(b.fix) && /--access lan/.test(b.fix), `docker bind '${bind}'`);
	}
	assert.match(pairBlocker({ inDocker: true, bind: '' }).why, /not published/);
	assert.equal(pairBlocker({ inDocker: true, bind: '', profiles: ['tailscale'] }), null, 'a Tailscale sidecar reaches the remote port without a published bind');
	assert.equal(pairBlocker({ inDocker: true, bind: '127.0.0.1', profiles: ['lan', 'cloudflare'] }), null, 'so does a Cloudflare Tunnel');
	assert.ok(pairBlocker({ inDocker: true, bind: '', profiles: ['https'] }), 'other profiles change nothing');
	assert.equal(pairBlocker({ inDocker: false, host: '0.0.0.0' }), null);
	assert.equal(pairBlocker({ inDocker: false, host: '10.50.1.142' }), null);
	assert.match(pairBlocker({ inDocker: false, host: '127.0.0.1' }).why, /127\.0\.0\.1 only/);
	assert.match(pairBlocker({ inDocker: false, host: '' }).why, /127\.0\.0\.1 only/);
});
