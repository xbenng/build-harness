# build push relay

Lets any build server send Apple Push to the iPhone and Mac apps without holding the app's APNs key. Only the relay holds the key.
Every message is end-to-end encrypted to the app (RFC 8291 aes128gcm), so the relay forwards bytes it cannot read. Design and the
decisions behind it (Ben, 2026-12-23: encrypted only, open sign-up with quotas, its own LXC behind the Pi):
`docs/research/2026-12-23-push-relay-design.md`. The build side is `app/lib/pushrelay.mjs` (`PUSH_RELAY_URL`).

Not to be confused with `relay/` (the remote-machines relay).

## Run it

```bash
RELAY_PUBLIC_URL=https://push.example.com \
APNS_KEY_FILE=/etc/push-relay/AuthKey_XXXXXXXXXX.p8 APNS_TEAM=XXXXXXXXXX APNS_TOPIC=com.example.app \
node push-relay/server.mjs
```

It needs `push-relay/` and `app/lib/apns.mjs` in the same layout (Node 22+, no npm packages). It serves plain HTTP on
`RELAY_BIND:RELAY_PORT` (127.0.0.1:8120) for a TLS proxy to front, and the admin API on 127.0.0.1:8121. Only `/v1/*` should be
proxied. State: `RELAY_DATA` (default `~/.local/state/push-relay/relay.json`, mode 600). `RELAY_TRUSTED_PROXY` = the proxy's address
(its `X-Forwarded-For` is then used for the per-address limits). `RELAY_LIMITS` = JSON overriding `DEFAULTS` in `relay.mjs`.

Admin, on the relay's host: `node push-relay/cli.mjs stats | list | log | suspend|resume|revoke <id> | quota <id> alertsPerHour=60 ...`

## API (v1)

| Who | Call | Answer |
|---|---|---|
| app | `POST /v1/devices {platform: "ios"\|"mac", token: <APNs token hex>, env: "production"\|"development"}` | `201 {handle, endpoint}`. 30 an hour per address. |
| app | `DELETE <endpoint>` | `204` (sign-out). Anyone holding the endpoint may delete it. |
| server | `POST /v1/instances` | `201 {id, token}` (open sign-up: 5 a day per address, 200 a day in all). Keep the token. |
| server | `POST <endpoint>/claim` (Bearer) | `204`: this server owns the endpoint now (call it when the app hands it over; an endpoint nobody claims is dropped after a day). `404` another server's, `410` gone, `429` over its device limit. |
| server | `GET /v1/me` (Bearer) | its id, status, device count, limits and use |
| server | `POST <endpoint>` (Bearer), body = aes128gcm, ≤ 2,900 bytes | `201` sent; `401` unknown token (sign up again); `403` suspended; `404` no such endpoint (or another server's); `410` gone (unregistered, or Apple dropped it); `413` too big; `415` not `Content-Encoding: aes128gcm`; `429` + `Retry-After`; `502` Apple refused |

Push headers: `Authorization: Bearer <token>`, `Content-Encoding: aes128gcm`, `TTL` (seconds, capped at a day), `Urgency`
(`high` = priority 10 for alerts), `X-Build-Kind: alert|background`, `Topic` (≤ 32 base64url characters, becomes `apns-collapse-id`).
The first server to claim or push to an endpoint owns it.

What Apple gets: alert `{"aps": {"alert": {"title": "Build", "body": "New notification"}, "mutable-content": 1, "sound": "default"}, "e": "<base64 body>"}`;
background `{"aps": {"content-available": 1}, "e": "..."}` (priority 5). The app's Notification Service Extension decrypts `e` (the
plaintext is the APNs payload build would have sent directly: `aps.alert`, `badge`, `thread-id`, `category`, `url`, `build`) and shows that
instead. If it cannot, the fixed words show.

## Limits (defaults)

Per server: 120 alerts an hour, 1,000 a day, 400 background pushes an hour, 25 devices; more than 10 pushes an hour that Apple
refuses as bad or dead tokens suspends it (fake tokens hurt the key's standing with Apple). Per endpoint: 60 alerts an hour. The whole
relay: 10,000 pushes a day that Apple took (refused ones do not count, so one bad server cannot spend it), 5,000 registrations a
day, 100,000 endpoints. Endpoints nobody claimed within 24 h, claimed ones nobody pushed to for 60 days, and servers with no
endpoints and no push for 90 days are dropped. Counters live in memory (a restart resets them; at most 200,000 keys, oldest first).
IPv6 addresses count per /64.

Set `RELAY_PUBLIC_URL` and `RELAY_TRUSTED_PROXY` (the relay warns at boot when either is missing). Turn off the proxy's access log
for `/v1/push/*` or strip paths from it: an endpoint URL is a capability. The admin port answers only `cli.mjs` on the host (no
`Origin` header, `Host` must be `127.0.0.1:<port>`).

## What it keeps

Instance token hashes, endpoint (handle) hashes, the APNs tokens. A rolling 24 h log in memory only: `{instance, kind, status, time}`.
No message content is ever readable here.

## Tests

`app/test/push-relay.test.mjs` runs this server on free ports with `RELAY_APNS_STUB` instead of Apple, together with build's sender.
