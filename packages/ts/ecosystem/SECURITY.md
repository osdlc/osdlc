# Security policy

## Reporting a vulnerability

Please report vulnerabilities privately. Do not open a public issue.

Use GitHub private vulnerability reporting on the repository: open the
[Security tab](https://github.com/osdlc/osdlc/security) and choose
"Report a vulnerability".

Include the version, a short description, and steps to reproduce. A minimal
code sample helps.

## Supported versions

Only the latest `0.x` release gets security fixes. The library is pre-1.0, so
older `0.x` releases are not patched. Upgrade to the latest release.

## What to expect

This is a small project. We aim to reply within a week. We will tell you
whether we accept the report and keep you updated until a fix is released.
We will credit you in the release notes if you want that.

## What this library does that matters for security

- It reads and writes one file, `repositories.yaml` in the osdlc config home,
  or the absolute path `OSDLC_REPOSITORIES` names. A write keeps a `.bak` of
  the old file beside it.
- The roots are machine-only. No repository's config can set them, so a
  cloned repository cannot point a tool at directories on a person's disk.
- It runs `git` in the caller's checkout, for the default roots. For the scan
  it runs `git` in each checkout it finds under the roots, and in that
  repository's main checkout, or in its bare store and the store's worktrees,
  wherever they are. When none of a store's worktrees is where git lists it, it
  also runs `git` in the checkouts inside the store's folder. It passes argument arrays, never through a shell, and
  reads the main checkout and the `origin` URL. git reads each repository's
  config as it always does. Every call unsets the variables that pick a
  repository (`GIT_DIR`, `GIT_WORK_TREE`, `GIT_COMMON_DIR`,
  `GIT_INDEX_FILE`, `GIT_OBJECT_DIRECTORY`,
  `GIT_ALTERNATE_OBJECT_DIRECTORIES`). In the scan, each call also works on
  the real path of the directory found (a symlink is followed) and sets
  `GIT_CEILING_DIRECTORIES` to its parent; the one that reads a bare store's
  HEAD names the store with `--git-dir` instead, which skips git's ownership
  check (`safe.directory`); it reads only the name of a branch. The directory
  counts only when git says it is the top of a working tree, or that its `.git`
  is a bare repository, whose worktrees are then checked the same way. So git
  never answers with a repository above it, even when the parent's path holds the
  path delimiter, which the ceiling variable cannot carry.
- For an `origin` that uses an SSH host alias, `@osdlc/typed-git` runs
  `ssh -G -- <alias>` from the home directory, with a 5 s limit. It reads
  the person's SSH config; it opens no connection. A checkout's own config
  chooses that host, and an OpenSSH before 9.6 puts it into a `Match exec`
  command unchecked. So the alias reaches ssh only when it is a plain host
  name (labels of letters, digits, `_` and `-`), and `locate` resolves it
  only for a checkout whose owner and name match the target. The hosts of
  checkouts that name another repository are never passed to ssh;
  `checkouts()`, which lists every checkout, resolves them all.
