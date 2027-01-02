"""The container vault's rules, without Docker: python3 vault/test_vaultd.py (needs python3-cryptography).
The end-to-end version, in real containers, is app/test/docker-vault-smoke.mjs."""
import base64, hashlib, json, os, shutil, socket, sys, tempfile, threading, time, unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import helper  # noqa: E402
import vaultd  # noqa: E402
from cryptography.hazmat.primitives import hashes  # noqa: E402
from cryptography.hazmat.primitives.asymmetric import ec  # noqa: E402

ORIGIN = 'https://build.example.com'
VALUE = 'FAKE-unit-value-91ab'
CHAT = {'chat': '0123abcd', 'title': 't'}


class Passkey:
    def __init__(self, ident='key-1'):
        self.id, self.key, self.count = ident, ec.generate_private_key(ec.SECP256R1()), 0

    def record(self):
        n = self.key.public_key().public_numbers()
        cose = bytes.fromhex('a5010203262001215820') + n.x.to_bytes(32, 'big') + bytes.fromhex('225820') + n.y.to_bytes(32, 'big')
        return {'id': self.id, 'publicKey': vaultd.b64u(cose)}

    def sign(self, challenge, origin=ORIGIN, flags=5):
        self.count += 1
        cdj = json.dumps({'type': 'webauthn.get', 'challenge': challenge, 'origin': origin}).encode()
        ad = hashlib.sha256(b'build.example.com').digest() + bytes([flags]) + self.count.to_bytes(4, 'big')
        sig = self.key.sign(ad + hashlib.sha256(cdj).digest(), ec.ECDSA(hashes.SHA256()))
        return {'id': self.id, 'response': {'clientDataJSON': vaultd.b64u(cdj), 'authenticatorData': vaultd.b64u(ad), 'signature': vaultd.b64u(sig)}}


class VaultTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix='vaultd-test-')
        vaultd.STATE, vaultd.KEY_FILE, vaultd.ORIGINS = self.dir, os.path.join(self.dir, 'key'), [ORIGIN]
        vaultd.challenges.clear()
        vaultd.enrolling.clear()
        self.jobs, self.real_job = [], vaultd.helper_job
        vaultd.helper_job = lambda job, timeout: (self.jobs.append(job), {'ok': True, 'code': 0, 'stdout': base64.b64encode(('got ' + job['value']).encode()).decode(), 'stderr': ''})[1]

    def tearDown(self):
        vaultd.helper_job = self.real_job
        shutil.rmtree(self.dir)

    def build(self, **req):
        return vaultd.handle('build', req)

    def refused(self, want, who='build', **req):
        with self.assertRaises(vaultd.VaultError) as c:
            vaultd.handle(who, req)
        self.assertEqual(c.exception.code, want, str(c.exception))

    def trust(self, pk):
        code = vaultd.handle('root', {'op': 'enroll_open'})['code']
        ch = self.build(op='enroll_challenge', code=code)['challenge']
        self.build(op='enroll', code=code, passkey=pk.record(), assertion=pk.sign(ch))

    def run_req(self, cmd='true'):
        return {'run': {'argv': ['sh', '-c', cmd], 'cwd': '/tmp', 'env': {}, 'inject': {'how': 'env', 'var': 'T'}}}

    def use(self, pk, **tweak):
        c = self.build(op='check', name='a/b', mode='run', **self.run_req(), **{'for': CHAT})
        return self.build(**{'op': 'use', 'name': 'a/b', 'mode': 'run', **self.run_req(), 'for': CHAT, 'assertion': pk.sign(c['challenge']), **tweak})

    def test_value_is_encrypted_and_tied_to_its_name(self):
        self.build(op='put', name='a/b', value=VALUE)
        blob = open(vaultd.secret_file('a/b'), 'rb').read()
        self.assertNotIn(VALUE.encode(), blob)
        shutil.copy(vaultd.secret_file('a/b'), vaultd.secret_file('c/d'))
        with self.assertRaises(vaultd.VaultError):
            vaultd.decrypt('c/d')

    def test_no_new_key_over_existing_secrets(self):
        self.build(op='put', name='a/b', value=VALUE)
        os.unlink(vaultd.KEY_FILE)
        with self.assertRaises(SystemExit):
            vaultd.load_key()

    def test_nothing_to_approve_with_fails_closed(self):
        self.build(op='put', name='a/b', value=VALUE, policy='allow')  # ignored: unsigned
        self.assertEqual(self.build(op='check', name='a/b', mode='run', **{'for': CHAT})['decision'], 'deny')
        self.refused('denied', op='use', name='a/b', mode='run', approved=True, **self.run_req(), **{'for': CHAT})
        vaultd.handle('root', {'op': 'meta', 'name': 'a/b', 'policy': 'allow'})  # from the host
        self.assertIn('«secret:a/b»', self.build(op='use', name='a/b', mode='run', **self.run_req(), **{'for': CHAT})['stdout'])

    def test_use_needs_a_signature_for_that_request(self):
        pk = Passkey()
        self.trust(pk)
        self.build(op='put', name='a/b', value=VALUE)
        self.refused('needs_approval', op='use', name='a/b', mode='run', approved=True, **self.run_req(), **{'for': CHAT})
        self.assertNotIn(VALUE, self.use(pk)['stdout'])
        for tweak in ({**self.run_req('env')}, {'assertion': pk.sign('nope')}, {'for': {'chat': 'ffffffff'}}):
            with self.assertRaises(vaultd.VaultError):
                self.use(pk, **tweak)
        with self.assertRaises(vaultd.VaultError):
            self.use(Passkey())  # same id, another key
        self.assertEqual(len(self.jobs), 1)

    def test_flags_and_origin(self):
        pk = Passkey()
        self.trust(pk)
        self.build(op='put', name='a/b', value=VALUE)
        for kw in ({'flags': 1}, {'origin': 'http://localhost:8888'}):
            c = self.build(op='check', name='a/b', mode='run', **self.run_req(), **{'for': CHAT})
            self.refused('needs_approval', op='use', name='a/b', mode='run', assertion=pk.sign(c['challenge'], **kw), **self.run_req(), **{'for': CHAT})

    def test_tap_only_is_opt_in(self):
        self.build(op='put', name='a/b', value=VALUE)
        use = dict(op='use', name='a/b', mode='run', approved=True, **self.run_req(), **{'for': CHAT})
        self.refused('denied', **use)  # by default a tap is nothing
        vaultd.TAP = True
        self.addCleanup(setattr, vaultd, 'TAP', False)
        c = self.build(op='check', name='a/b', mode='run', **self.run_req(), **{'for': CHAT})
        self.assertEqual((c['decision'], 'challenge' in c), ('ask', False))
        self.refused('needs_approval', **{**use, 'approved': False})
        self.refused('needs_approval', **{**use, 'approved': 'yes'})
        self.assertNotIn(VALUE, self.build(**use)['stdout'])
        self.refused('needs_approval', op='meta', name='a/b', policy='allow', approved=True)  # a tap never changes anything
        self.refused('needs_approval', op='delete', name='a/b', approved=True)
        self.refused('needs_approval', op='challenge', action={'op': 'delete', 'name': 'a/b'})
        vaultd.handle('root', {'op': 'meta', 'name': 'a/b', 'policy': 'deny-agents'})
        self.refused('denied', **use)

    def test_changes_need_a_signature(self):
        pk = Passkey()
        self.trust(pk)
        self.build(op='put', name='a/b', value=VALUE)
        self.refused('needs_approval', op='meta', name='a/b', policy='allow')
        self.refused('needs_approval', op='delete', name='a/b')
        self.refused('needs_approval', op='put', name='a/b', value='x', replace=True, form=True)
        self.refused('bad_request', op='grant', name='a/b', chat='0123abcd')
        self.refused('bad_request', op='put', name='bitwarden/master-password', value='x')
        self.refused('bad_request', op='put', name='sites/example.com/sam', value='x')  # no website check here, so no such names
        self.refused('bad_request', who='root', op='put', name='sites/example.com/sam', value='x')
        self.refused('forbidden', op='enroll_open')
        self.refused('forbidden', op='passkey_remove', id=pk.id)
        req = {'op': 'meta', 'name': 'a/b', 'policy': 'ask-once-per-chat'}
        ch = self.build(op='challenge', action=req)['challenge']
        self.assertEqual(self.build(**req, assertion=pk.sign(ch))['secret']['policy'], 'ask-each-use')

    def test_enrolment(self):
        pk = Passkey()
        self.refused('forbidden', op='enroll_challenge', code='AAAAAAAAAA')
        code = vaultd.handle('root', {'op': 'enroll_open'})['code']
        ch = self.build(op='enroll_challenge', code=code)['challenge']
        self.refused('needs_approval', op='enroll', code=code, passkey=pk.record(), assertion=Passkey().sign(ch))
        vaultd.enrolling['exp'] = time.time() - 1
        self.refused('forbidden', op='enroll_challenge', code=code)

    def test_scrub_before_cap(self):
        raw = b'x' * (vaultd.OUT_CAP - 5) + VALUE.encode()
        out, cut = vaultd.cleaned(raw, False, VALUE, 'a/b')
        self.assertTrue(cut)
        self.assertNotIn(VALUE[:5], out)

    def test_a_waiting_helper_is_kept_and_answers(self):
        """The socket a helper waits on carries the server's 30 s timeout: looking at it must not block or drop it."""
        ours, theirs = socket.socketpair()
        ours.settimeout(30)
        vaultd.helper_job = self.real_job
        threading.Thread(target=vaultd.helper_wait, args=(ours, ours.makefile('rb')), daemon=True).start()
        threading.Thread(target=lambda: (theirs.recv(65536), theirs.sendall(b'{"ok": true}\n')), daemon=True).start()
        started = time.time()
        self.assertEqual(vaultd.helper_job({'op': 'run'}, 10), {'ok': True})
        self.assertLess(time.time() - started, 3)

    def test_helper_runs_and_ends_a_command(self):
        job = {'op': 'run', 'argv': ['sh', '-c', 'printf %s "$T"'], 'cwd': '/tmp', 'env': {'PATH': '/usr/bin:/bin'}, 'inject': {'how': 'env', 'var': 'T'}, 'value': VALUE, 'timeout_s': 20}
        self.assertEqual(base64.b64decode(helper.run(job)['stdout']).decode(), VALUE)
        slow = helper.run({**job, 'argv': ['sleep', '30'], 'timeout_s': 1})
        self.assertTrue(slow['timed_out'])


if __name__ == '__main__':
    unittest.main()
