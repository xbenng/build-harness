// The chat's PreToolUse matcher (Live in lib/chat.mjs) fails CLOSED (private issue #41, audit RUN-4, 2026-12-22): a dangerHook that throws,
// answers something invalid or takes longer than HOOK_TIMEOUT_S blocks the tool call instead of letting it run unchecked (the SDK's default
// is 'continue'). The vault and secret-form checks live in that hook, so a vault check that breaks or hangs must not wave a use through.
// With 'block' the SDK refuses to start a session on a Claude Code too old to honor it (a paired machine's): that chat fails at start and
// says to update Claude Code. Checked against the real CLI: test/e2e-hook-fail-closed.mjs.
export const HOOK_TIMEOUT_S = 60;
export const preToolUse = (fn, timeout = HOOK_TIMEOUT_S) => [{ hooks: [fn], onFailure: 'block', timeout }];
