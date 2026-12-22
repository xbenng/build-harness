// Site settings and the helpers built on them. The settings are read in lib/config.mjs (docs/PACKAGING-PLAN.md lists them;
// .env.example documents each); this module keeps the old import path and adds what is derived from them.
import { PUBLIC_ORIGIN, USER_NAME, HOST_LABEL, HOSTMON_URL, HOSTMON_API, HOSTMON_VM, VSCODE_TUNNEL, SHARE_ORIGIN, ACCOUNT_HINTS_RAW, BUILD_VERSION, UPDATE_CHANNEL } from './config.mjs';
export { PUBLIC_ORIGIN, USER_NAME, HOST_LABEL, HOSTMON_URL, HOSTMON_API, HOSTMON_VM, VSCODE_TUNNEL, SHARE_ORIGIN };

// Possessive, capitalised at the start of a sentence when asked: "Ben's" / "the user's".
export const USER_S = `${USER_NAME}'s`;
export const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
export const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); // for regexes built from the name

// ACCOUNT_HINTS="account:regex,..." guesses a project's account from its path when the catalogue names none (e.g. work:acme).
// Each regex is matched case-insensitively against the folder path; the first account whose regex matches wins. Empty = no guessing.
export const ACCOUNT_HINTS = ACCOUNT_HINTS_RAW.split(',').map((x) => { const i = x.indexOf(':'); if (i < 1) return null; try { return [x.slice(0, i).trim(), new RegExp(x.slice(i + 1).trim(), 'i')]; } catch { return null; } }).filter((h) => h && h[1].source !== '(?:)');
export const accountHint = (p, has = () => true) => ACCOUNT_HINTS.find(([a, re]) => has(a) && re.test(p))?.[0] || null;

// What the page needs to know (GET /api/site). Never secrets.
// The version shown in Settings: the baked release (BUILD_VERSION, a container image), else the deployed commit's short hash (a native install,
// handed over once at boot by server.mjs), else "dev". The commit of a release is never shown: it stays private.
let deployedCommit = '';
export const setDeployedCommit = (c) => { deployedCommit = String(c || '').slice(0, 8); };
// the tunnel this server runs, found by itself when VSCODE_TUNNEL is not set (lib/machine-code.mjs `local`, issue #49)
let foundTunnel = null; export const setFoundTunnel = (n) => { foundTunnel = typeof n === 'string' && /^[A-Za-z0-9][A-Za-z0-9-]{0,19}$/.test(n) ? n : null; };
export const siteInfo = () => ({ origin: PUBLIC_ORIGIN, userName: USER_NAME, hostLabel: HOST_LABEL, hostmon: HOSTMON_URL || null, vscodeTunnel: VSCODE_TUNNEL || foundTunnel || null, version: BUILD_VERSION || deployedCommit || 'dev', channel: UPDATE_CHANNEL || null });
