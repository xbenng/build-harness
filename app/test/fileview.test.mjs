// node test/fileview.test.mjs — the file viewer's access rules (lib/files.mjs), a table of allowed and denied paths.
import { roots, rootOf, hidden, splitLine, expand, rawType } from '../lib/files.mjs';
let failed = 0;
const check = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `\n     got  ${JSON.stringify(got)}\n     want ${JSON.stringify(want)}`}`); };
const home = '/home/user', projects = '/srv/projects';
const rs = roots({ home, projects, tmp: '/tmp' });
// verdict: 'ok', 'hidden', or 'outside'
const verdict = (p) => (!rootOf(p, rs) ? 'outside' : hidden(p, { home, roots: rs }) ? 'hidden' : 'ok');
const table = {
	ok: ['/home/user/notes.md', '/home/user/.claude/projects/x/y.jsonl', '/home/user/.claude/settings.json', '/home/user/.local/state/build-scratch/a.txt', '/home/user/.claude-work/projects/a.jsonl', '/srv/projects/acme-workspace/projects/nash-energy/review.md', '/srv/projects/tools/cjob/README.md', '/srv/projects/build-harness/app/lib/chat.mjs', '/srv/projects/x/tokens.md', '/srv/projects/x/Some File.pdf', '/srv/projects/x/environment.md', '/tmp/x.md', '/tmp/shots/a.png'],
	hidden: ['/home/user/.ssh/id_rsa', '/home/user/.ssh', '/home/user/.ssh/config', '/home/user/.gnupg/pubring.kbx', '/home/user/.claude.json', '/home/user/.claude/.credentials.json', '/home/user/.claude-work/.credentials.json', '/home/user/.claude-work/.claude.json', '/home/user/.local/state/build/auth.json', '/home/user/.local/state/build', '/home/user/.config/ntfy/token', '/home/user/.aws/credentials', '/home/user/.docker/config.json', '/home/user/.netrc', '/home/user/.git-credentials', '/home/user/.bitcoin/wallet.dat', '/home/user/.sparrow/x',
		'/srv/projects/p/.env', '/srv/projects/p/.env.local', '/srv/projects/p/.env/x', '/srv/projects/p/api_token.txt', '/srv/projects/p/secrets.yaml', '/srv/projects/p/credentials.json', '/srv/projects/p/db-password', '/srv/projects/p/server.key', '/srv/projects/p/c.PEM', '/srv/projects/p/a.kdbx', '/srv/projects/p/id_ed25519', '/srv/projects/p/id_rsa.pub', '/srv/projects/p/wallets/a.json', '/srv/projects/p/Sparrow/x', '/srv/projects/p/secret/a.md', '/home/user/proj/.ssh/x'],
	hidden2: ['/home/user/.config/gh/hosts.yml', '/home/user/.config/vstun/token.json', '/home/user/.config/tunnel/client.json', '/home/user/.config/transmission-daemon/settings.json', '/home/user/.config/other/a.conf', '/home/user/.config', '/srv/projects/maple-agent/db.env', '/home/user/x/vnc-view.env', '/home/user/.npmrc', '/home/user/.kube/config', '/home/user/.local/share/keyrings/login.keyring', '/srv/projects/build-harness/.git/config', '/home/user/.pgpass'],
	outside: ['/etc/passwd', '/etc/shadow', '/var/tmp/x.md', '/tmpfoo/x.md', '/root/.bashrc', '/home/other/a.md', '/home/userx/a.md', '/srv/other/a.md', '/srv/projectsfoo/a.md', '/'],
};
for (const [want, paths] of Object.entries(table)) for (const p of paths) check(`${want}: ${p}`, verdict(p), want.replace(/\d$/, ''));
check('a file named environment.md is fine', verdict('/home/user/notes/environment.md'), 'ok');
check('.git/HEAD is fine', verdict('/srv/projects/build-harness/.git/HEAD'), 'ok');

check('.. escaping a root is outside', verdict(expand('/home/user/workspace/../../../etc/passwd', { home })), 'outside');
check('.. staying inside is fine', verdict(expand('/home/user/a/../b.md', { home })), 'ok');
check('~ expands to home', expand('~/x/y.md', { home }), '/home/user/x/y.md');
check('~ alone', expand('~', { home }), '/home/user');
check('relative with a session folder', expand('app/lib/chat.mjs', { home, cwd: '/srv/projects/build-harness' }), '/srv/projects/build-harness/app/lib/chat.mjs');
check('relative with no session is refused', expand('app/x.mjs', { home }), null);
check('../ resolves against the folder', expand('../b.md', { home, cwd: '/home/user/a' }), '/home/user/b.md');
check('line :73', splitLine('/p/review.md:73'), { p: '/p/review.md', line: 73, end: 0 });
check('range :10-20', splitLine('a/b.mjs:10-20'), { p: 'a/b.mjs', line: 10, end: 20 });
check('#L12', splitLine('a.md#L12'), { p: 'a.md', line: 12, end: 0 });
check('#L3-L9', splitLine('a.md#L3-L9'), { p: 'a.md', line: 3, end: 9 });
check('line:col', splitLine('a.js:5:9'), { p: 'a.js', line: 5, end: 0 });
check('no suffix', splitLine('/p/a b.pdf'), { p: '/p/a b.pdf', line: 0, end: 0 });
check('html is served as text', rawType('x.html').type, 'text/plain; charset=utf-8');
check('svg stays an image (sandboxed by CSP)', rawType('x.svg').type, 'image/svg+xml');
check('pdf', rawType('x.PDF').type, 'application/pdf');
check('unknown is a download', rawType('x.bin'), { type: 'application/octet-stream', inline: false });
console.log(failed ? `${failed} FAILED` : 'all ok');
process.exit(failed ? 1 : 0);
