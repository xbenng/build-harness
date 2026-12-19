# Contributing to build

Thanks for wanting to help. build is a phone-first web app that drives real Claude Code sessions, so a bug here can run
commands on someone's machine. The rules below are mostly about keeping it safe, fast and easy to review.

- **Developer guide:** [docs/dev/](docs/dev/README.md): architecture, dev setup, testing, and the rules every change keeps.
- **Security problems:** never in a public issue. See [SECURITY.md](SECURITY.md).
- **Behaviour:** [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

## Before you start

- **Small fixes** (a bug, a typo, a missing setting): open a pull request directly.
- **Anything bigger** (a new feature, a new dependency, a new endpoint, a change to how chats run or what they may touch):
  open an issue first and describe the problem and your idea. build has a lot of moving parts that are not obvious from one
  file, and a short discussion saves you rewriting a finished PR.
- **New dependencies** need a reason. The server has few, the page has no bundler and no framework, and that is on purpose.

## How a change gets in

This GitHub repository is a **published export** of the maintainer's main development tree, not the tree itself. Each
release is produced by a script that copies the code, leaves out private notes and deployment files, checks that nothing
personal is left, and publishes the result. A pull request is still merged here, with the Merge button, and then flows back:

1. **You open a PR** against `main` here, as usual. Fill in the template: what changed, why, and what you tested.
2. **Checks run on the PR.** GitHub Actions runs the unit suite on Linux x64 and arm64 and checks that the installers parse
   (`.github/workflows/checks.yml`), and the release gate (`.github/workflows/gate.yml`): the pages load on a throwaway instance,
   the Docker install from this tree works end to end (voice, jobs, virtual desktops, an update on a running stack), and the
   published stable release's own updater takes this tree. A PR can be merged only when all of them pass.
3. **Review happens on the PR.** The maintainer (and anyone else) comments; you push fixes to your branch.
4. **The maintainer merges it** (squash, so one commit on `main`). Within minutes that commit is applied to the main tree
   upstream with `git am`, so **your name and email stay as the commit author**, and run through the upstream checks (the
   privacy guard, the end-to-end and browser checks that need fixtures not shipped here, performance).
5. **The next release carries it.** It replaces the tree on `main` with the new export, which includes your change, usually
   within the hour. Contributors are credited by name in the release notes. If a merged PR does not apply upstream or fails a
   check there, the maintainer finishes it by hand and says so on the PR; the release waits for it.

The upstream tree is private; this repository is its public face. Every release adds **one commit** to `main` with the whole
tree (no history of the individual upstream changes; merged PRs stay in the history before it), tagged `v<version>` with a [GitHub Release](../../releases) carrying the
install bundle. New releases go out to the *edge* channel automatically and are promoted to *stable* after a day of use, so a
merged PR usually reaches edge within the hour; ask on the PR if you need it sooner.

Because each release is a snapshot, a branch of yours made before a release may not rebase cleanly onto the new `main`. Move
your work across with a fresh branch from the new `main` and `git cherry-pick` your commits before you ask for a final review.
