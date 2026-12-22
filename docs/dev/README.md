# Developer guide

For people changing build's code. Start with [CONTRIBUTING.md](../../CONTRIBUTING.md) for how a change gets in.

| Page | What is in it |
|---|---|
| [architecture.md](architecture.md) | How the pieces fit: the server, the route table, the feed, the page modules, settings, the Agent SDK, the host runner, Docker modes |
| [setup-and-testing.md](setup-and-testing.md) | Clone, install, run a throwaway instance, build the Docker images; unit, end-to-end, browser and perf checks |
| [rules.md](rules.md) | The rules every change keeps (server, page, tests, performance, design, privacy) and what reviewers look for |

**Notes that are not here.** Comments in the code often name `docs/features/…` or `docs/research/…`. Those are the
maintainer's working notes in the private upstream tree ([CONTRIBUTING.md](../../CONTRIBUTING.md)) and are not exported, so
don't look for them. The code and its comments are the reference. For how the parts fit, read [architecture.md](architecture.md).
For a feature that needs more than that, ask on an issue.

The quick version:

```bash
git clone https://github.com/xbenng/build-harness.git build && cd build
git config core.hooksPath .githooks         # runs scripts/check.sh before you push to main
(cd app && npm ci)
scripts/check.sh                            # syntax, module links, ratchets, unit tests (10-20 s)
eval "$(app/test/instance.sh start)"        # a throwaway server: prints BASE, D, PORT
xdg-open "$BASE"                            # or paste it into a browser
app/test/instance.sh stop "$D"
```
