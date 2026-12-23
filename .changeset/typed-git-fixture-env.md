---
'@osdlc/typed-git': patch
---

Fixed: two bugs, listed below, with corrections to the README and TSDoc.

- `./testing`: `makeGitFixture`, `makeOriginAndCheckout` and `makeBareAndWorker` run their `git init` and `git clone` under the fixture's `identity` too. An `identity` that sets `GIT_CONFIG_GLOBAL` and `GIT_CONFIG_NOSYSTEM`, as the README says to, now also keeps out `init.templateDir`, whose hooks used to be copied into the fixture, and `clone.defaultRemoteName`.
- `AsyncGit.fileBytesAt` names the argv that ran in its failure, with the backend's `--git-dir`, `--work-tree` and `-c` settings, as `Git.fileBytesAt` does.
