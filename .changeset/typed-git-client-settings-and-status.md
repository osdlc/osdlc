---
"@osdlc/typed-git": minor
---

Client-wide settings, a one-call status report, and pinned rename detection.

- `Git` and `cliBackend` take `config`, a list of `[key, value]` pairs passed as `-c <key>=<value>` before every command, and `timeoutMs`, the default time limit for every call. Each call takes `config` too, after the client's. A bad key (empty, no `.`, a leading `-`, or holding `=` or a newline) throws a `TypeError` before git runs.
- `env` on the client, the backend and each call now takes `undefined` values, which remove the variable from git's environment (`{ GIT_DIR: undefined }`). The type is `GitEnv`.
- `cliBackend` and every `AsyncGit` call take `processGroup` and `killTree`, command-seam's options of the same names, so a timeout or an abort also kills what git started.
- `statusReport({ paths, untrackedFiles, ignored, noRenames, ignoreSubmodules })` reads `git status --porcelain=v2 --branch -z` into `{ branch, head, upstream, ahead, behind, entries }`, where each entry says whether its path is staged, unstaged, untracked or unmerged, with a rename's source and a submodule's state. `head` is `null` on an unborn branch. `parseStatusV2` is exported for callers that run the command themselves.
- `repoState()` says whether a merge, rebase, `git am`, cherry-pick, revert or bisect is under way, and whether HEAD is detached. `gitPath(name)` and `gitPaths(names)` answer `rev-parse --path-format=absolute --git-path`.
- `diffNameStatus` and `diffNameOnly` now always pass `--find-renames` (or `--no-renames`), so `diff.renames` in the user's config no longer changes their records. Both take `renameThreshold`; `diffNameOnly` takes `noRenames`; `diffNameStatus` takes `ignoreSubmodules` (`none`, `untracked`, `dirty` or `all`).
- `worktreeAdd` takes `hooksPath`, which runs `git -c core.hooksPath=<dir> worktree add`, to choose which `post-checkout` hook runs, or none.
- New exported types: `GitEnv`, `GitConfigEntry`, `IgnoreSubmodules`, `StatusReport`, `StatusReportEntry`, `StatusReportOptions`, `SubmoduleStatus`, `RepoState`.
