// The machine a chat runs on (docs/dev/remote-machines.md, "The abstraction: Machine"). Every place in build that touches the
// computer where a chat's claude runs (starting it, checking its folder, reading its transcript) asks the chat's Machine instead
// of the local disk. LocalMachine is exactly what build always did; RemoteMachine (lib/remote-machine.mjs) does the same over a
// paired build-agent. ChatManager.machineOf(view) picks one by view.machine ('local' when unset).
//
// The SDK's transcript readers (getSessionInfo, getSessionMessages, ...) read files under CLAUDE_CONFIG_DIR. sdk(account, cwd, fn)
// runs fn(opts) with that set for the chat's profile: locally the profile's own folder and opts = { dir: cwd }; remotely a
// read-through cache of that machine's transcripts and opts = {} (the readers then find the session by id in any project folder,
// so build never has to reproduce how Claude Code on another platform names its project folders).
import { chatSpawner } from './scope.mjs';
import { assertCwd } from './cwd-check.mjs';

export const LOCAL = 'local';
export const isRemote = (id) => Boolean(id) && id !== LOCAL;

export class LocalMachine {
	// inAccount(account, fn): lib/chat.mjs's switch of CLAUDE_CONFIG_DIR around SDK calls
	constructor({ inAccount }) { this.id = LOCAL; this.remote = false; this.inAccount = inAccount; }
	get online() { return true; }
	get label() { return 'This computer'; }
	// for options.spawnClaudeCodeProcess: the chat's own scope, or the host runner in host mode (lib/scope.mjs)
	spawner(viewId, opts) { return chatSpawner(viewId, opts); }
	// throws a status-carrying error for a folder that is gone or not a folder (lib/cwd-check.mjs)
	checkCwd(cwd) { return assertCwd(cwd); }
	sdk(account, cwd, fn) { return this.inAccount(account, () => fn({ dir: cwd })); }
	// an attachment saved under DATA_DIR/uploads: already where this machine's claude can read it
	place(_sessionId, saved) { return saved; }
}

// A machine id that names no machine (removed, or the feature turned off): every call fails with this, so a chat on it says why.
export class MissingMachine {
	constructor(id) { this.id = id; this.remote = true; }
	get online() { return false; }
	get label() { return this.id; }
	_fail() { return Object.assign(new Error(`This chat runs on the machine "${this.id}", which is no longer paired with build.`), { status: 409, code: 'EMACHINEGONE' }); }
	spawner() { throw this._fail(); }
	checkCwd() { return Promise.reject(this._fail()); }
	sdk() { return Promise.reject(this._fail()); }
	place() { return Promise.reject(this._fail()); }
	shelve() { return Promise.reject(this._fail()); }
	call() { return Promise.reject(this._fail()); } // a question for its agent (progress bars, ...): there is none
	buildctl() { return {}; }
}
