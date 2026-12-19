// Which Chrome the e2e tests drive (the Playwright cache, ~/.cache/ms-playwright, was gone on this box on 2026-12-07): CHROME_EXE (the
// headless viewer) and CHROME_FULL (a headed browser run on a desktop), else Playwright's newest installed builds (no fixed build number:
// a pinned 1217 left 78 by-hand scripts unable to start once 1228 replaced it, 2026-12-19), else ~/.local/opt/google-chrome.
import { existsSync, readdirSync } from 'node:fs';
import os from 'node:os';

const PW = `${os.homedir()}/.cache/ms-playwright`;
const GC = `${os.homedir()}/.local/opt/google-chrome/opt/google/chrome/chrome`;
const pick = (...p) => p.find((x) => x && existsSync(x)) || p.filter(Boolean).at(-1);
// the newest <prefix><build>/<exe> in the Playwright cache, or null
const newest = (prefix, exe) => { try { return readdirSync(PW).filter((d) => d.startsWith(prefix) && /^\d+$/.test(d.slice(prefix.length))).sort((a, b) => b.slice(prefix.length) - a.slice(prefix.length)).map((d) => `${PW}/${d}/${exe}`).find((x) => existsSync(x)) || null; } catch { return null; } };
export const SHELL_EXE = pick(process.env.CHROME_EXE, newest('chromium_headless_shell-', 'chrome-headless-shell-linux64/chrome-headless-shell'), GC);
export const FULL_EXE = pick(process.env.CHROME_FULL, newest('chromium-', 'chrome-linux64/chrome'), GC);
