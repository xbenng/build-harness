#!/usr/bin/env python3
"""The secrets vault as a container (compose.vault.yaml): secrets encrypted at rest, used on request, never handed to chats.

In the sandboxed install the build server and every chat run as one user in one container, so this daemon cannot tell them
apart. Everything on the public socket is "some process in the build container", and the rules follow from that:

- an approval is only ever a passkey assertion (Face ID) over a challenge this daemon made for that exact request, checked
  against keys pinned in its own volume; "approved: true" is never believed, unless the install opts into tap-only mode
  (VAULT_APPROVAL=tap) for having no passkey: then any chat can fake an approval, and it only stops accidents;
- there are no grants: any process could claim the chat that holds one;
- every change needs an assertion too, except adding a new secret, which then gets the default (strictest) policy;
- a passkey is pinned only with a one-time code printed on the admin socket, which the build container cannot reach.

Sockets: VAULT_SOCKET (shared with the build container; its root helper connects here too) and VAULT_ADMIN_SOCKET (inside
this container only: `docker compose exec vault vault ...`). One JSON request per connection, one JSON line back.
Values come in `put` and go out only to the helper, for one use. They are never in a reply to a client, a log or the audit.
"""
import base64, binascii, hashlib, json, os, re, secrets as rnd, select, socket, socketserver, struct, sys, threading, time
import urllib.parse

VERSION = '1'
STATE = os.environ.get('VAULT_STATE', '/var/lib/vault')
KEY_FILE = os.environ.get('VAULT_KEY_FILE', '/var/lib/vault-key/key')
SOCKET = os.environ.get('VAULT_SOCKET', '/run/vault/vault.sock')
ADMIN_SOCKET = os.environ.get('VAULT_ADMIN_SOCKET', '/run/vault-admin/admin.sock')
BUILD_UID = int(os.environ.get('BUILD_UID') or 1000)
HELPER_UID = int(os.environ.get('VAULT_HELPER_UID') or 0)  # tests only: the helper is the build container's root
HOME = os.environ.get('VAULT_HOME', '/home/build')
XAUTH_DIR = os.environ.get('VAULT_XAUTH_DIR', '/run/build/')
ORIGINS = [o.strip().rstrip('/') for o in os.environ.get('VAULT_ORIGIN', '').split(',') if o.strip()]

APPROVAL = os.environ.get('VAULT_APPROVAL') or 'passkey'
TAP = APPROVAL == 'tap'  # a plain Approve tap counts for a use (never for a change)

MAX_REQ = 1 << 20
OUT_CAP = 256 * 1024
MAX_CONNS = 64
MAX_WAITERS = 4
MAX_CHALLENGES = 500
MAX_SECRETS = 500
AUDIT_CAP = 8 * 1024 * 1024
CHALLENGE_S = 120
ENROLL_S = 600

NAME_RE = re.compile(r'^[a-z0-9][a-z0-9._-]*(/[a-z0-9][a-z0-9._-]*)*$')
KINDS = {'api-key', 'token', 'password', 'private-key', 'card', 'bank', 'env', 'other'}
POLICIES = {'ask-each-use', 'ask-once-per-chat', 'allow', 'deny-agents'}
ENV_KEEP = {'PATH', 'HOME', 'LANG', 'TERM', 'XDG_RUNTIME_DIR', 'DISPLAY', 'XAUTHORITY', 'TZ', 'USER', 'LOGNAME', 'SSH_AUTH_SOCK', 'AWS_REGION', 'AWS_PROFILE'}
ENV_PREFIX = ('LC_', 'GIT_', 'GH_')
NO_BITWARDEN = {'bw_search', 'link', 'migrate', 'generate', 'report', 'rollback'}

lock = threading.RLock()
challenges = {}  # challenge (b64url) -> {purpose, binding, exp}
waiters = []     # idle helper connections: {sock, rfile, done}
waiting = threading.Condition()
enrolling = {}   # {code, exp} while an enrolment is open


class VaultError(Exception):
    def __init__(self, code, msg):
        super().__init__(msg)
        self.code = code


def now_ms():
    return int(time.time() * 1000)


# ---------- passkey (WebAuthn) checks ----------
def b64u(b):
    return base64.urlsafe_b64encode(b).rstrip(b'=').decode()


def b64u_dec(s):
    if not isinstance(s, str):
        raise ValueError('not text')
    return base64.urlsafe_b64decode(s + '=' * (-len(s) % 4))


def binding_of(obj):
    return hashlib.sha256(json.dumps(obj, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def new_challenge(purpose, binding):
    now = time.time()
    with lock:
        for c in [c for c, e in challenges.items() if e['exp'] < now]:
            del challenges[c]
        while len(challenges) >= MAX_CHALLENGES:
            del challenges[next(iter(challenges))]
        c = b64u(rnd.token_bytes(32))
        challenges[c] = {'purpose': purpose, 'binding': binding, 'exp': now + CHALLENGE_S}
    return c


def cbor(b, i=0, depth=0):
    """Minimal CBOR decoder for COSE keys: unsigned/negative ints, byte/text strings, arrays, maps."""
    ib = b[i]
    mt, ai = ib >> 5, ib & 31
    i += 1
    if ai < 24:
        n = ai
    elif ai in (24, 25, 26, 27):
        size = {24: 1, 25: 2, 26: 4, 27: 8}[ai]
        n = int.from_bytes(b[i:i + size], 'big')
        i += size
    else:
        raise ValueError('unsupported CBOR')
    if depth > 4 or (mt in (4, 5) and n > 32):
        raise ValueError('CBOR too deep or large')
    if mt == 0:
        return n, i
    if mt == 1:
        return -1 - n, i
    if mt == 2:
        return bytes(b[i:i + n]), i + n
    if mt == 3:
        return b[i:i + n].decode(), i + n
    if mt == 4:
        out = []
        for _ in range(n):
            v, i = cbor(b, i, depth + 1)
            out.append(v)
        return out, i
    if mt == 5:
        out = {}
        for _ in range(n):
            k, i = cbor(b, i, depth + 1)
            v, i = cbor(b, i, depth + 1)
            out[k] = v
        return out, i
    raise ValueError('unsupported CBOR type')


def cose_key(raw):
    from cryptography.hazmat.primitives.asymmetric import ec, rsa, ed25519
    m, _ = cbor(raw)
    kty, alg = m.get(1), m.get(3)
    if kty == 2 and m.get(-1) == 1:
        return ec.EllipticCurvePublicNumbers(int.from_bytes(m[-2], 'big'), int.from_bytes(m[-3], 'big'), ec.SECP256R1()).public_key(), alg or -7
    if kty == 3:
        return rsa.RSAPublicNumbers(int.from_bytes(m[-2], 'big'), int.from_bytes(m[-1], 'big')).public_key(), alg or -257
    if kty == 1 and m.get(-1) == 6:
        return ed25519.Ed25519PublicKey.from_public_bytes(m[-2]), alg or -8
    raise ValueError('unsupported key type')


def pinned():
    return {k['id']: k for k in load('passkeys.json', [])}


def check_signature(assertion, key, purpose, binding):
    """One WebAuthn assertion (AuthenticationResponseJSON) against public key `key` and a challenge made here for
    `purpose` and `binding`. The challenge is used up either way. Returns the sign counter."""
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.asymmetric import ec, padding

    def fail(why):
        return VaultError('needs_approval', 'Face ID check failed: %s' % why)

    r = assertion['response']
    try:
        cdj = b64u_dec(r['clientDataJSON'])
        cd = json.loads(cdj)
        ad = b64u_dec(r['authenticatorData'])
        sig = b64u_dec(r['signature'])
        challenge, typ, origin = cd['challenge'], cd['type'], cd['origin']
        if not isinstance(challenge, str) or not isinstance(origin, str):
            raise ValueError('not text')
    except (KeyError, ValueError, TypeError):
        raise fail('malformed signature')
    with lock:
        entry = challenges.pop(challenge, None)
    if not entry or entry['exp'] < time.time():
        raise fail('unknown or expired challenge')
    if entry['purpose'] != purpose or entry['binding'] != binding:
        raise fail('the signature is for a different request')
    if typ != 'webauthn.get':
        raise fail('wrong type')
    if origin not in ORIGINS:
        raise fail('wrong origin (the vault is set up for %s: VAULT_ORIGIN)' % (', '.join(ORIGINS) or 'none'))
    if len(ad) < 37 or ad[:32] != hashlib.sha256(urllib.parse.urlparse(origin).hostname.encode()).digest():
        raise fail('wrong site')
    if not (ad[32] & 0x01 and ad[32] & 0x04):
        raise fail('user presence and verification are required')
    try:
        pub, alg = cose_key(b64u_dec(key['publicKey']))
        signed = ad + hashlib.sha256(cdj).digest()
        if alg == -7:
            pub.verify(sig, signed, ec.ECDSA(hashes.SHA256()))
        elif alg == -257:
            pub.verify(sig, signed, padding.PKCS1v15(), hashes.SHA256())
        elif alg == -8:
            pub.verify(sig, signed)
        else:
            raise ValueError('unsupported algorithm')
    except Exception:
        raise fail('bad signature')
    return int.from_bytes(ad[33:37], 'big')


def verify_assertion(assertion, purpose, binding):
    if not isinstance(assertion, dict) or not isinstance(assertion.get('response'), dict):
        raise VaultError('needs_approval', 'Face ID check failed: no signature came with the call')
    ident = assertion.get('id')
    key = pinned().get(ident) if isinstance(ident, str) else None
    if not key:
        raise VaultError('needs_approval', 'Face ID check failed: that passkey is not trusted by the vault')
    count = check_signature(assertion, key, purpose, binding)
    with lock:
        counters = load('passkey_counters.json', {})
        old = counters.get(key['id'], 0)
        if count and old and count <= old:
            raise VaultError('needs_approval', 'Face ID check failed: replayed signature (counter)')
        if count:
            counters[key['id']] = count
            save('passkey_counters.json', counters)
    return key['id']


def use_binding(chat, name, mode, req):
    """What a signature for a use covers: this secret, this mode and exactly this command / desktop / file time."""
    what = req.get(mode) if isinstance(req.get(mode), dict) else {}
    return binding_of({'chat': chat, 'name': name, 'mode': mode, 'what': what})


def admin_binding(req):
    return binding_of({k: v for k, v in req.items() if k not in ('assertion', '_from', 'for')})


# ---------- store ----------
def p(*a):
    return os.path.join(STATE, *a)


def load(name, default):
    try:
        with open(p(name)) as f:
            return json.load(f)
    except FileNotFoundError:
        return default


def save(name, data):
    tmp = p(name + '.tmp')
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'w') as f:
        json.dump(data, f, indent=1, sort_keys=True)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, p(name))


def audit(row):
    row = {'at': now_ms(), **{k: v for k, v in row.items() if v not in (None, '')}}
    with lock:
        try:
            if os.path.getsize(p('audit.jsonl')) > AUDIT_CAP:
                os.replace(p('audit.jsonl'), p('audit.jsonl.1'))
        except OSError:
            pass
        fd = os.open(p('audit.jsonl'), os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
        with os.fdopen(fd, 'a') as f:
            f.write(json.dumps(row, sort_keys=True) + '\n')


def secret_file(name):
    return p('secrets', hashlib.sha256(name.encode()).hexdigest() + '.enc')


def load_key():
    """The store's key, on its own volume. Made on first start; never made again over existing secrets."""
    try:
        with open(KEY_FILE, 'rb') as f:
            key = f.read()
    except FileNotFoundError:
        if os.path.isdir(p('secrets')) and any(n.endswith('.enc') for n in os.listdir(p('secrets'))):
            raise SystemExit('vault: there are secrets but no key at %s; restore the key volume (a new key cannot read them)' % KEY_FILE)
        key = rnd.token_bytes(32)
        fd = os.open(KEY_FILE, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o400)
        with os.fdopen(fd, 'wb') as f:
            f.write(key)
            f.flush()
            os.fsync(f.fileno())
    if len(key) != 32:
        raise SystemExit('vault: %s is not a 32-byte key' % KEY_FILE)
    return key


def cipher():
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    return AESGCM(load_key())


def encrypt(name, value):
    os.makedirs(p('secrets'), mode=0o700, exist_ok=True)
    nonce = rnd.token_bytes(12)
    blob = nonce + cipher().encrypt(nonce, value.encode(), name.encode())
    out = secret_file(name)
    fd = os.open(out + '.tmp', os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'wb') as f:
        f.write(blob)
        f.flush()
        os.fsync(f.fileno())
    os.replace(out + '.tmp', out)


def decrypt(name):
    try:
        with open(secret_file(name), 'rb') as f:
            blob = f.read()
    except FileNotFoundError:
        raise VaultError('not_found', 'no secret %s' % name)
    try:
        return cipher().decrypt(blob[:12], blob[12:], name.encode()).decode()
    except Exception:
        raise VaultError('failed', 'could not decrypt %s (is this the key volume that goes with these secrets?)' % name)


def check_name(n):
    if not isinstance(n, str) or len(n) > 100 or not NAME_RE.fullmatch(n) or '..' in n.split('/'):
        raise VaultError('bad_request', 'name: lowercase letters, digits, . _ - and / between parts (e.g. openai/api_key), at most 100')
    return n


def get_meta(name):
    m = load('meta.json', {}).get(name)
    if not m:
        raise VaultError('not_found', 'no secret %s' % name)
    return m


def defaults(kind):
    return {'sensitivity': 'high' if kind in ('card', 'bank') else 'normal', 'policy': 'ask-each-use', 'file_ok': False}


def apply_meta(m, req):
    if 'label' in req:
        if not isinstance(req['label'], str):
            raise VaultError('bad_request', 'label: text')
        m['label'] = ' '.join(req['label'].split())[:120]
    if 'kind' in req:
        if req['kind'] not in KINDS:
            raise VaultError('bad_request', 'kind: one of ' + ', '.join(sorted(KINDS)))
        m['kind'] = req['kind']
    if 'sensitivity' in req:
        if req['sensitivity'] not in ('normal', 'high'):
            raise VaultError('bad_request', 'sensitivity: normal or high')
        m['sensitivity'] = req['sensitivity']
    if 'policy' in req:
        if req['policy'] not in POLICIES:
            raise VaultError('bad_request', 'policy: one of ' + ', '.join(sorted(POLICIES)))
        # "once per chat" would be once for every chat here (no identity), so it is kept as what it does
        m['policy'] = 'ask-each-use' if req['policy'] == 'ask-once-per-chat' else req['policy']
    if 'file_ok' in req:
        m['file_ok'] = bool(req['file_ok'])
    return m


def decide(m):
    """allow | ask | deny for any process of the build container."""
    pol = m.get('policy', 'ask-each-use')
    if pol == 'allow':
        return 'allow', 'policy allow: any chat may use it'
    if pol == 'deny-agents':
        return 'deny', 'this secret is not for chats (deny-agents)'
    if TAP:
        return 'ask', 'tap-only mode: a plain Approve counts, and any chat could fake it'
    if not pinned():
        return 'deny', 'no device is trusted by the vault yet, so nothing can be approved: run `docker compose exec vault vault enroll`, then trust your device on the Vault page'
    return 'ask', 'every use is approved with Face ID'


# ---------- scrubbing ----------
def forms(value):
    v = value.encode()
    out = {value}
    for enc in (base64.b64encode(v), base64.urlsafe_b64encode(v)):
        s = enc.decode()
        out.add(s)
        out.add(s.rstrip('='))
    out.add(urllib.parse.quote(value, safe=''))
    out.add(urllib.parse.quote_plus(value))
    h = binascii.hexlify(v).decode()
    out.add(h)
    out.add(h.upper())
    if value.strip() != value:
        out.add(value.strip())
    return sorted((x for x in out if len(x) >= 4), key=len, reverse=True)


def scrub(text, value, name):
    if len(value) < 4:
        return text
    for f in forms(value):
        text = text.replace(f, '«secret:%s»' % name)
    return text


def cleaned(raw, cut, value, name):
    """A command's output: scrubbed whole, THEN capped, so a value on the boundary cannot survive in part."""
    if cut:  # the helper cut the stream: drop its tail, which may hold the start of a value the scrub cannot match
        raw = raw[:max(0, len(raw) - 8 * len(value.encode()) - 16)]
    s = scrub(raw.decode('utf-8', 'replace'), value, name)
    return s[:OUT_CAP], cut or len(s) > OUT_CAP


# ---------- the helper in the build container ----------
def alive(sock):
    """A waiting helper says nothing until it has a job, so something to read means it hung up."""
    try:
        return not select.select([sock], [], [], 0)[0]
    except (OSError, ValueError):
        return False


def helper_job(job, timeout):
    """Hand one job to a waiting helper and read its answer. A job that was sent is never sent again (it may have run)."""
    end = time.time() + 5
    with waiting:
        while True:
            while waiters:
                w = waiters.pop(0)
                if alive(w['sock']):
                    break
                w['done'].set()
            else:
                if not waiting.wait(max(0, end - time.time())) and time.time() >= end:
                    raise VaultError('failed', 'the vault helper is not running in the build container')
                continue
            break
    try:
        w['sock'].settimeout(timeout)
        w['sock'].sendall((json.dumps(job) + '\n').encode())
        line = w['rfile'].readline(8 * 1024 * 1024)
        if not line.endswith(b'\n'):
            raise VaultError('failed', 'the vault helper went away during this use; it may or may not have happened')
        return json.loads(line)
    except (OSError, ValueError):
        raise VaultError('timeout', 'the vault helper did not answer in time; this use may or may not have happened')
    finally:
        w['done'].set()


def helper_wait(sock, rfile):
    w = {'sock': sock, 'rfile': rfile, 'done': threading.Event()}
    with waiting:
        while len(waiters) >= MAX_WAITERS:
            waiters.pop(0)['done'].set()
        waiters.append(w)
        waiting.notify_all()
    w['done'].wait()


# ---------- use ----------
def clean_env(env):
    out = {}
    for k, v in (env if isinstance(env, dict) else {}).items():
        if isinstance(k, str) and isinstance(v, str) and (k in ENV_KEEP or k.startswith(ENV_PREFIX)) and '\0' not in v:
            out[k] = v
    out.setdefault('PATH', '/usr/local/bin:/usr/bin:/bin')
    out.setdefault('HOME', HOME)
    return out


def plan(mode, req, name):
    """The helper job for a use, without the value. Raises bad_request before anything is decided or decrypted."""
    if mode == 'run':
        r = req.get('run')
        if not isinstance(r, dict) or not isinstance(r.get('argv'), list) or not r['argv'] or not all(isinstance(a, str) and '\0' not in a for a in r['argv']):
            raise VaultError('bad_request', 'run.argv: a non-empty list of strings')
        inj = r.get('inject') or {'how': 'env', 'var': 'SECRET'}
        if not isinstance(inj, dict) or inj.get('how') not in ('env', 'stdin', 'file'):
            raise VaultError('bad_request', 'run.inject.how: env, stdin or file')
        if inj['how'] != 'stdin' and not (isinstance(inj.get('var'), str) and re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]{0,63}', inj['var'])):
            raise VaultError('bad_request', 'run.inject.var: an environment variable name')
        cwd = r.get('cwd') if isinstance(r.get('cwd'), str) and r['cwd'].startswith('/') else HOME
        t = r.get('timeout_s', 120)
        t = max(1, min(600, t if isinstance(t, (int, float)) else 120))
        return {'op': 'run', 'argv': r['argv'], 'cwd': cwd, 'env': clean_env(r.get('env')), 'inject': {'how': inj['how'], 'var': inj.get('var')}, 'timeout_s': t}
    if mode == 'type':
        ty = req.get('type') if isinstance(req.get('type'), dict) else {}
        disp, xa = ty.get('display'), ty.get('xauthority')
        if not (isinstance(disp, str) and re.fullmatch(r':\d{1,4}', disp)):
            raise VaultError('bad_request', 'type.display: like ":201"')
        if not (isinstance(xa, str) and xa.startswith(XAUTH_DIR) and '..' not in xa):
            raise VaultError('bad_request', 'type.xauthority: a file under %s' % XAUTH_DIR)
        d = ty.get('delay_ms', 60)
        d = max(0, min(500, d if isinstance(d, int) else 60))
        return {'op': 'type', 'display': disp, 'xauthority': xa, 'delay_ms': d, 'timeout_s': 120}
    ttl = (req.get('file') or {}).get('ttl_min', 10) if isinstance(req.get('file') or {}, dict) else 10
    ttl = max(1, min(120, ttl if isinstance(ttl, (int, float)) else 10))
    return {'op': 'file', 'name': name.split('/')[-1], 'expires_at': now_ms() + int(ttl * 60_000), 'timeout_s': 30}


def describe(mode, req):
    r = req.get(mode) if isinstance(req.get(mode), dict) else {}
    if mode == 'run':
        argv = r.get('argv') if isinstance(r.get('argv'), list) else []
        inj = r.get('inject') if isinstance(r.get('inject'), dict) else {}
        return ('%s  (cwd %s; secret via %s%s)' % (' '.join(str(a) for a in argv)[:400], r.get('cwd', '?'), inj.get('how', '?'), ' ' + str(inj['var']) if inj.get('var') else ''))[:600]
    if mode == 'type':
        return 'type into desktop %s' % r.get('display', '?')
    return 'RAM file for %s min' % r.get('ttl_min', 10)


def do_use(chat, title, req):
    name = check_name(req.get('name'))
    m = get_meta(name)
    mode = req.get('mode')
    if mode not in ('run', 'type', 'file'):
        raise VaultError('bad_request', 'mode: run, type or file')
    if req.get('which', 'current') != 'current':
        raise VaultError('bad_request', 'generated passwords are not part of the vault container yet')
    job = plan(mode, req, name)
    decision, why = decide(m)
    reason = req.get('reason')
    base = {'op': 'use', 'name': name, 'identity': 'build', 'chat': chat, 'title': title, 'mode': mode, 'detail': describe(mode, req), 'reason': reason[:300] if isinstance(reason, str) else None}
    if mode == 'file' and decision != 'deny' and (not m.get('file_ok') or m.get('sensitivity') == 'high'):
        decision, why = 'deny', 'this secret may not be handed out as a file (file mode is off, or it is high sensitivity)'
    if decision == 'deny':
        audit({**base, 'decision': 'deny'})
        raise VaultError('denied', why)
    tapped = decision == 'ask' and TAP and req.get('approved') is True
    if decision == 'ask' and not tapped:
        if req.get('assertion') is None:
            audit({**base, 'decision': 'ask'})
            raise VaultError('needs_approval', why)
        try:
            verify_assertion(req.get('assertion'), 'use', use_binding(chat, name, mode, req))
        except VaultError as e:
            audit({**base, 'decision': 'ask', 'reason': str(e)[:200]})
            raise
    value = decrypt(name)
    how = 'tap' if tapped else 'approved' if decision == 'ask' else 'allow'
    audit({**base, 'decision': how})  # before it runs: a use that is cut off is still on record
    started = time.time()
    res = helper_job({**job, 'value': value}, job['timeout_s'] + 30)
    with lock:
        meta = load('meta.json', {})
        if name in meta:
            meta[name]['last_used'] = now_ms()
            meta[name]['uses'] = meta[name].get('uses', 0) + 1
            save('meta.json', meta)
    if not res.get('ok'):
        raise VaultError('failed', scrub(str(res.get('error') or 'the helper failed'), value, name)[:300])
    if mode == 'type':
        if res.get('code') != 0:
            raise VaultError('failed', 'typing failed (exit %s): %s' % (res.get('code'), scrub(base64.b64decode(res.get('stderr', '')).decode('utf-8', 'replace'), value, name)[:300]))
        return {'exit': 0}
    if mode == 'file':
        if res.get('code') != 0:
            raise VaultError('failed', 'could not write the file (exit %s)' % res.get('code'))
        return {'path': base64.b64decode(res.get('stdout', '')).decode().strip(), 'expires_at': job['expires_at']}
    so, t1 = cleaned(base64.b64decode(res.get('stdout', '')), bool(res.get('cut_stdout')), value, name)
    se, t2 = cleaned(base64.b64decode(res.get('stderr', '')), bool(res.get('cut_stderr')), value, name)
    out = {'exit': res.get('code') if res.get('code') is not None else -1, 'stdout': so, 'stderr': se, 'truncated': t1 or t2, 'duration_ms': int((time.time() - started) * 1000)}
    if res.get('timed_out'):
        out['timed_out'] = True
    return out


# ---------- enrolment ----------
def open_enrolment():
    abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
    code = ''.join(rnd.choice(abc) for _ in range(10))
    with lock:
        enrolling.clear()
        enrolling.update(code=code, exp=time.time() + ENROLL_S)
    return {'code': code[:5] + '-' + code[5:], 'minutes': ENROLL_S // 60}


def check_code(code):
    got = re.sub(r'[^A-Z0-9]', '', str(code or '').upper())
    with lock:
        if not enrolling or enrolling['exp'] < time.time() or not rnd.compare_digest(got.encode(), enrolling['code'].encode()):
            raise VaultError('forbidden', 'that code is wrong or has expired: get a new one with `docker compose exec vault vault enroll`')
    return got


def do_enroll(req):
    """The code proves whoever asks can run a command on the host; the signature, that the key is on the device in hand."""
    if req['op'] == 'enroll_challenge':
        code = check_code(req.get('code'))
        return {'challenge': new_challenge('enroll', binding_of({'code': code})), 'rp_id': urllib.parse.urlparse(ORIGINS[0]).hostname if ORIGINS else ''}
    code = check_code(req.get('code'))
    k = req.get('passkey')
    if not (isinstance(k, dict) and isinstance(k.get('id'), str) and 0 < len(k['id']) <= 512 and isinstance(k.get('publicKey'), str) and len(k['publicKey']) <= 4096):
        raise VaultError('bad_request', 'passkey: {id, publicKey}')
    a = req.get('assertion')
    if not isinstance(a, dict) or not isinstance(a.get('response'), dict) or a.get('id') != k['id']:
        raise VaultError('needs_approval', 'Face ID check failed: the signature must come from the passkey being trusted')
    check_signature(a, k, 'enroll', binding_of({'code': code}))
    name = ' '.join(str(k.get('name') or 'a device').split())[:60]
    with lock:
        check_code(code)  # one use
        enrolling.clear()
        keys = [x for x in load('passkeys.json', []) if x['id'] != k['id']]
        keys.append({'id': k['id'], 'publicKey': k['publicKey'], 'name': name, 'at': now_ms()})
        save('passkeys.json', keys)
    audit({'op': 'enroll', 'identity': 'build', 'detail': '%s (%s)' % (name, k['id'][:12])})
    return {'trusted': name}


# ---------- requests ----------
def public(m):
    out = {k: m[k] for k in ('name', 'label', 'kind', 'sensitivity', 'policy', 'file_ok', 'created', 'rotated', 'last_used', 'uses') if k in m}
    out['source'] = 'local'
    return out


def acting(req):
    """The chat a request says it acts for: a label for the card's binding and the audit, never an identity."""
    f = req.get('for')
    if f is None:
        return None, None
    if not isinstance(f, dict) or not isinstance(f.get('chat'), str) or not re.fullmatch(r'[0-9a-f]{8}[0-9a-f-]*', f['chat']):
        raise VaultError('bad_request', 'for: {"chat": "<chat id>", "title"?}')
    title = f.get('title') if isinstance(f.get('title'), str) else ''
    return f['chat'][:8], title[:120]


def handle(who, req):
    """who: 'build' (the shared socket) or 'root' (the admin socket, inside the vault container)."""
    if not isinstance(req, dict) or not isinstance(req.get('op'), str):
        raise VaultError('bad_request', 'a JSON object with "op"')
    op = req['op']
    if op == 'helper':
        raise VaultError('forbidden', 'only the helper (the build container\'s root) waits for jobs')
    if op == 'ping':
        return {'version': VERSION, 'identity': who}
    if op == 'list':
        return {'secrets': [public(m) for m in sorted(load('meta.json', {}).values(), key=lambda m: m['name'])]}
    if op == 'audit':
        rows = []
        try:
            with open(p('audit.jsonl')) as f:
                rows = [json.loads(l) for l in f if l.strip()]
        except FileNotFoundError:
            pass
        if isinstance(req.get('chat'), str):
            rows = [r for r in rows if r.get('chat') == req['chat'][:8]]
        if isinstance(req.get('name'), str):
            rows = [r for r in rows if r.get('name') == req['name']]
        lim = req.get('limit', 200)
        return {'rows': rows[::-1][:max(1, min(2000, lim if isinstance(lim, int) else 200))]}
    # what build asks any vault for that a container vault does not have
    if op == 'grants':
        return {'grants': []}
    if op == 'revoke':
        return {'revoked': 0}
    if op == 'grant':
        raise VaultError('bad_request', 'the vault container has no grants: it cannot tell one chat from another, so every use is approved')
    if op == 'bw_status':
        return {'ready': False, 'status': 'not set up'}
    if op == 'sudo_pending':
        return {'requests': []}
    if op in NO_BITWARDEN or (op == 'check' and req.get('mode') == 'generate'):
        if op == 'check':
            return {'decision': 'deny', 'reason': 'generated passwords are not part of the vault container yet'}
        raise VaultError('failed', 'Bitwarden and generated passwords are not part of the vault container yet')
    if op == 'stage2_status':
        return {'stage2': {'use': not TAP, 'admin': True, 'sudo': False}, 'passkeys_pinned': bool(pinned()), 'container': True, 'tap': TAP}
    if op == 'check':
        chat, _ = acting(req)
        m = get_meta(check_name(req.get('name')))
        d, why = decide(m)
        mode = req.get('mode')
        if mode not in ('run', 'type', 'file'):
            raise VaultError('bad_request', 'mode: run, type or file')
        if d != 'deny' and mode == 'file' and (not m.get('file_ok') or m.get('sensitivity') == 'high'):
            d, why = 'deny', 'this secret may not be handed out as a file'
        out = {'decision': d, 'reason': why, 'policy': m.get('policy'), 'sensitivity': m.get('sensitivity'), 'label': m.get('label', ''), 'kind': m.get('kind')}
        if d == 'ask' and chat and not TAP:
            out['challenge'] = new_challenge('use', use_binding(chat, m['name'], mode, req))
            out['rp_id'] = urllib.parse.urlparse(ORIGINS[0]).hostname if ORIGINS else ''
            out['stage2'] = True
        return out
    if op == 'use':
        if who != 'build':
            raise VaultError('forbidden', 'secrets are used from a chat, not from the admin socket')
        chat, title = acting(req)
        if not chat:
            raise VaultError('forbidden', 'a use says which chat it is for')
        return do_use(chat, title, req)
    if op == 'challenge':
        a = req.get('action')
        if not isinstance(a, dict) or not isinstance(a.get('op'), str):
            raise VaultError('bad_request', 'action: the exact admin request to be signed')
        if not pinned():
            raise VaultError('needs_approval', 'changing a secret needs a trusted passkey; or do it on the computer build runs on: docker compose exec vault vault (policy, delete, put --replace)')
        return {'challenge': new_challenge('admin', admin_binding(a)), 'rp_id': urllib.parse.urlparse(ORIGINS[0]).hostname if ORIGINS else '', 'stage2': True}
    if op in ('enroll_challenge', 'enroll'):
        return do_enroll(req)
    if op in ('enroll_open', 'passkeys', 'passkey_remove'):
        if who != 'root':
            raise VaultError('forbidden', 'only from the host: docker compose exec vault vault ...')
        if op == 'enroll_open':
            if not ORIGINS:
                raise VaultError('failed', 'VAULT_ORIGIN is not set: put the https (or http://localhost) address build is opened at in .env')
            return open_enrolment()
        if op == 'passkeys':
            return {'passkeys': [{k: x.get(k) for k in ('id', 'name', 'at')} for x in load('passkeys.json', [])]}
        with lock:
            keys = load('passkeys.json', [])
            keep = [x for x in keys if x['id'] != req.get('id')]
            save('passkeys.json', keep)
        audit({'op': 'passkey_remove', 'identity': who, 'detail': str(req.get('id'))[:12]})
        return {'removed': len(keys) - len(keep)}
    if op == 'put':
        return do_put(who, req)
    if op in ('meta', 'delete'):
        name = check_name(req.get('name'))
        get_meta(name)
        if who != 'root':
            verify_assertion(req.get('assertion'), 'admin', admin_binding(req))
        with lock:
            meta = load('meta.json', {})
            if name not in meta:
                raise VaultError('not_found', 'no secret %s' % name)
            if op == 'meta':
                meta[name] = apply_meta(meta[name], req)
            else:
                del meta[name]
                try:
                    os.unlink(secret_file(name))
                except FileNotFoundError:
                    pass
            save('meta.json', meta)
        audit({'op': op, 'name': name, 'identity': who, 'detail': ', '.join(k for k in req if k not in ('op', 'name', 'assertion')) or None})
        return {'secret': public(meta[name])} if op == 'meta' else {'unlinked': False}
    raise VaultError('bad_request', 'unknown op %s' % op[:40])


def do_put(who, req):
    name = check_name(req.get('name'))
    v = req.get('value')
    if not isinstance(v, str) or not v or len(v) > 64 * 1024 or '\0' in v:
        raise VaultError('bad_request', 'value: 1 to 65536 characters of text')
    if name.split('/')[0] in ('sites', 'bitwarden'):
        raise VaultError('bad_request', 'names under sites/ and bitwarden/ are reserved (website checks and Bitwarden are not part of the vault container yet)')
    signed = who == 'root'
    if not signed and req.get('assertion') is not None:
        verify_assertion(req.get('assertion'), 'admin', admin_binding(req))
        signed = True
    with lock:
        meta = load('meta.json', {})
        old = meta.get(name)
        if old and not req.get('replace'):
            raise VaultError('exists', '%s already exists (replace: true to overwrite)' % name)
        if old and not signed:
            raise VaultError('needs_approval', 'replacing %s needs Face ID: replace its value on the Vault page' % name)
        if not old and len(meta) >= MAX_SECRETS:
            raise VaultError('failed', 'the vault is full (%d secrets)' % MAX_SECRETS)
        kind = req.get('kind') if req.get('kind') in KINDS else (old or {}).get('kind', 'other')
        m = {**defaults(kind), **(old or {}), 'name': name, 'kind': kind}
        m.setdefault('label', name)
        m.setdefault('created', now_ms())
        # an unsigned put may come from any chat: it names and labels the secret, never loosens what guards it
        apply_meta(m, {k: req[k] for k in (('label', 'sensitivity', 'policy', 'file_ok') if signed else ('label',)) if k in req})
        if old:
            m['rotated'] = now_ms()
        encrypt(name, v)
        meta[name] = m
        save('meta.json', meta)
    audit({'op': 'put', 'name': name, 'identity': who, 'detail': 'replaced' if old else 'new'})
    return {'name': name, 'replaced': bool(old), 'source': 'local'}


# ---------- sockets ----------
def peer_uid(sock):
    _pid, uid, _gid = struct.unpack('3i', sock.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize('3i')))
    return uid


class Server(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True
    request_queue_size = 64

    def __init__(self, path, admin):
        self.admin = admin
        self.slots = threading.BoundedSemaphore(MAX_CONNS)
        try:
            os.unlink(path)
        except FileNotFoundError:
            pass
        super().__init__(path, Handler)
        # the peer's uid is the check (below), so the mode only has to let the other container's users connect
        os.chmod(path, 0o600 if admin else 0o666)


class Handler(socketserver.StreamRequestHandler):
    timeout = 30

    def reply(self, res):
        try:
            self.wfile.write((json.dumps(res) + '\n').encode())
        except OSError:
            pass

    def handle(self):
        uid = peer_uid(self.request)
        helper = False
        try:
            if self.server.admin:
                if uid not in (0, os.getuid()):
                    raise VaultError('forbidden', 'not for this user')
                who = 'root'
            elif uid == HELPER_UID:
                helper, who = True, None
            elif uid == BUILD_UID:
                who = 'build'
            else:
                raise VaultError('forbidden', 'only the build container may use this socket')
            if not self.server.slots.acquire(blocking=False):
                raise VaultError('failed', 'the vault is busy; try again')
            try:
                line = self.rfile.readline(MAX_REQ + 1)
                if len(line) > MAX_REQ:
                    raise VaultError('bad_request', 'request too large')
                try:
                    req = json.loads(line)
                except (ValueError, RecursionError):
                    raise VaultError('bad_request', 'not JSON')
                if not helper:
                    res = {'ok': True, **handle(who, req)}
            finally:
                self.server.slots.release()
            if helper:  # the helper's connection waits for a job and takes no slot
                if not isinstance(req, dict) or req.get('op') != 'helper':
                    raise VaultError('forbidden', 'the helper only waits for jobs')
                helper_wait(self.request, self.rfile)
                return
        except VaultError as e:
            res = {'ok': False, 'code': e.code, 'error': str(e)}
        except OSError:
            return
        except Exception as e:  # never echo request content
            print('[vault] error: %s' % type(e).__name__, file=sys.stderr, flush=True)
            res = {'ok': False, 'code': 'failed', 'error': 'internal error (%s)' % type(e).__name__}
        self.reply(res)


def serve():
    os.umask(0o077)
    if os.getuid() in (BUILD_UID, HELPER_UID):
        raise SystemExit('vault: it must run as a user of its own, not the build user (BUILD_UID=%d)' % BUILD_UID)
    for o in ORIGINS:
        u = urllib.parse.urlparse(o)
        if not u.hostname or not (u.scheme == 'https' or u.scheme == 'http' and u.hostname == 'localhost'):
            raise SystemExit('vault: VAULT_ORIGIN %s: passkeys need https, or http://localhost' % o)
    if APPROVAL not in ('passkey', 'tap'):
        raise SystemExit('vault: VAULT_APPROVAL is passkey (the default) or tap, not %s' % APPROVAL[:40])
    if TAP:
        print('[vault] TAP-ONLY: a use is approved by a plain tap, which any chat can fake (VAULT_APPROVAL=tap)', flush=True)
    os.makedirs(STATE, mode=0o700, exist_ok=True)
    load_key()
    public_srv = Server(SOCKET, admin=False)
    admin_srv = Server(ADMIN_SOCKET, admin=True)
    threading.Thread(target=admin_srv.serve_forever, daemon=True).start()
    print('[vault] listening (version %s, origins %s, %d trusted devices)' % (VERSION, ', '.join(ORIGINS) or 'none', len(pinned())), flush=True)
    public_srv.serve_forever()


if __name__ == '__main__':
    serve()
