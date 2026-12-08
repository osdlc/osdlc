---
"@osdlc/pr-update": minor
---

`update` no longer runs git in a kept worktree's owner only because the owner holds pr-update's clone marker (`pr-update-clone.json`). Before it lists or discards a kept tree through an owner other than a clone the run uses, it checks that owner as `kept push` does. An owner a record spells through `..` is refused. One that holds the marker must be a clone in the clone directory (`<dir>/<host>/<owner>/<name>.git`) that passes the clone checks. Any other owner, except the checkout serving the run and the project root, must have a git directory and `config` that no one else can write. When the check fails, the tree and its owner are left alone, the PR is skipped with `kept worktree <path> stays: <why>`, and `--discard-kept` lists the record in `keptRefused`.

`kept push` and `mirror prune` also refuse a claimed clone outside the clone directory, and, for one named as a clone is, say how to name its directory. `kept push` takes `--mirror-dir`, as `mirror list` and `mirror prune` do. A tree kept by `update --mirror-dir <dir>` needs the same flag. A dead run worktree whose owner is a clone of another clone directory is pruned only by `mirror prune --mirror-dir <that dir>`. `mirror prune` runs no git in a kept tree's owner that fails the check; the tree stays.

For library hosts: `ManagedClones.cloneDir()` is new and optional, and is called on the host, so it may be a method. Without it, a kept tree whose owner claims to be a clone, and is not one the run uses, is left alone.
