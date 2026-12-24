# Security model

build gives whoever can use its page a Claude Code session that runs commands without asking. Treat access to the page
like SSH access to the account it runs as.

## What protects it

- **Network allowlist.** The app answers only loopback, the peers in `DIRECT_ALLOW`, and the proxy in `TRUSTED_PROXY`.
  Through the proxy, only clients whose `X-Forwarded-For` address is in `ALLOW_IPS` get in. This relies on the proxy
  *overwriting* `X-Forwarded-For`: never let your proxy trust a client-supplied value (in Caddy: no `trusted_proxies`).
- **Origin check and CSP.** State-changing requests must come from `PUBLIC_ORIGIN` (or `ORIGINS`), so other web pages on
  an allowed device cannot drive it.
- **Passkey lock (optional).** Settings → Face ID lock: each device needs a passkey, renewed weekly.
- **Phones: a login-only port.** Phones and other devices never use port 3009. They use a second port (3011) that serves
  nothing but a pairing page until a device has paired once with a code made on this machine (Settings -> Phones and other
  devices); a paired device can be removed there at any time. This holds for every way of reaching it: the LAN setup
  (`--access lan`), Tailscale and Cloudflare Tunnel. Neither Tailscale's nor Cloudflare's login replaces pairing.
- **Cloudflare Tunnel is checked by build itself.** With `--cloudflare` / `-Cloudflare`, build refuses every request through
  the tunnel that does not carry a valid Cloudflare Access login for your Access application (team and audience set by the
  installer). A tunnel whose hostname has no Access application in front therefore gets nothing, not even the pairing page.
- **Container (sandboxed mode).** Chats see only the mounted folders. Host mode deliberately gives them your whole account.

## What does not

- **No danger list.** Destructive commands are not intercepted in this release.
- **Prompt injection.** Anything Claude reads (web pages, files, email via connectors) can try to steer it. Consider
  `"disableClaudeAiConnectors": true` in Claude Code's `settings.json` if your account has connectors you do not want a
  shell session to use.
- **Share links** (off by default) publish a chat read-only at an unguessable URL; anyone with the link can read it.

## Recommendations

- Never publish port 3009 to the internet or the LAN (the installers refuse to). For phones use the login-only port: on your
  LAN (`--access lan`), on your tailnet (`--tailscale`, Tailscale's free plan is for personal use only), or on the internet
  only through `--cloudflare`: a Cloudflare Tunnel to the login-only port, behind a Cloudflare Access policy that lets in only
  your email (one-time PIN), with build checking the Access login on every request. Point the tunnel at `build:3011`, never 3009
  (3009 refuses the tunnel anyway).
- Keep `ALLOW_IPS` as narrow as you can (your phone's and laptop's addresses or your tailnet's range).
- Turn on the passkey lock if more than one person can reach the network.
- Run it as a user that does not hold secrets you would not hand to Claude.

## Reporting

Please report a security problem privately, not in a public issue, pull request or discussion.

1. On the repository's **Security** tab, choose **Report a vulnerability**
   ([direct link](https://github.com/xbenng/build-harness/security/advisories/new)). You need to be signed in to GitHub.
2. Describe what you found, which release you run, and the steps to reproduce it.

What happens next:

- The report is visible only to you, the maintainer and anyone the maintainer adds to help with the fix. Replies and questions go in that report.
- The fix is worked on privately, and the maintainer publishes no details of the problem until a release with the fix is available.
- After that release, the maintainer publishes the advisory and offers you credit in it (you can decline).
