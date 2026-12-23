// Where the deploy files are for the two wake e2e scripts that rehearse deploy.sh. One tree holds them today (<ROOT>/deploy); after the
// split they are in the ops repo: `git config build.opsTree` (a relative value is taken from the main checkout), default <main checkout>/ops.
// Returns the folder that holds deploy.sh and build.service, or null when there is none (the script then says it is skipped).
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const git = (root, ...a) => { try { return execFileSync('git', ['-C', root, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };
export function findDeployDir(root) {
	const has = (d) => existsSync(path.join(d, 'deploy.sh')) && existsSync(path.join(d, 'build.service'));
	if (has(path.join(root, 'deploy'))) return path.join(root, 'deploy');
	const common = git(root, 'rev-parse', '--path-format=absolute', '--git-common-dir');
	if (!common) return null;
	const main = path.dirname(common), set = git(root, 'config', 'build.opsTree').replace(/^~(?=\/|$)/, os.homedir());   // ~ as deploy/ship.sh reads it
	const ops = set ? path.resolve(main, set) : path.join(main, 'ops');
	return has(path.join(ops, 'deploy')) ? path.join(ops, 'deploy') : null;
}
