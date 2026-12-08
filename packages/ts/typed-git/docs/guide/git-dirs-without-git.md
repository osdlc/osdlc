---
title: Finding git directories without git
description: Read a checkout's git directory, common directory and main checkout from files, and cover the usual hand-written readers with one call.
---

Some code must find a repository's files without running git: it runs where
git may be missing, before it is safe to spawn a process, or too often to
spawn one each time. Such code tends to grow its own reader of `.git`
files, and each copy handles a different subset of git's rules.
`resolveGitDirs` is one reader for all of them. The
[README](../../README.md#also-finding-a-checkout-without-git) is the
reference; this page shows how its answer covers each kind of hand-written
reader.

## The layouts

| `.git` at the checkout | `gitDir` | `commonDir` | `linked` | `mainCheckout` |
| --- | --- | --- | --- | --- |
| a folder (a main checkout) | `<dir>/.git` | `<dir>/.git` | `false` | `<dir>` |
| a file naming `<main>/.git/worktrees/<id>` (a linked worktree) | the record | from its `commondir`: `<main>/.git` | `true` | `<main>` |
| the same, with the record pruned | the record's path (`gitDirExists: false`) | inferred: `<main>/.git` | `true` | `<main>` |
| a file naming a whole repository (`--separate-git-dir`, a submodule) | that repository | the same | `false` | `null` |
| none | — | — | — | the call answers `null` |

A `gitdir:` line may be relative; it is read from the folder holding the
`.git` file, as git reads it. A `commondir` is read from the git directory.

## Replacing a hand-written reader

**"Where are this checkout's HEAD and refs?"** A reader that follows the
`gitdir:` line, then the `commondir` file, to read `HEAD` from the git
directory and refs from the common directory:

```ts
const dirs = resolveGitDirs(checkout, { invalid: "null" });
if (dirs === null) return null;
readFileSync(join(dirs.gitDir, "HEAD"), "utf8");         // this worktree's HEAD
readFileSync(join(dirs.commonDir, "packed-refs"), "utf8"); // shared refs
```

**"Where is `info/exclude`?"** It lives in the common directory, so a
linked worktree reads its main checkout's:

```ts
const common = resolveGitDirs(root, { invalid: "null" })?.commonDir ?? null;
```

**"Which repository owns this worktree, and is the record really this
tree's?"** A record whose `gitdir` back-pointer names another tree belongs to
a copy or a moved folder, not to this one:

```ts
const dirs = resolveGitDirs(tree, { invalid: "null" });
const owner =
  dirs !== null && dirs.dotGitKind === "file" && dirs.commonDirSource === "commondir" &&
  dirs.backLinkMatches === true
    ? dirs.commonDir
    : null;
```

**"Which git directory does this `.git` name, even if its record is
gone?"** The default `invalid: "throw"` reports a `.git` file that names
nothing, and a pruned record still gets its common directory from the
record's path:

```ts
const named = resolveGitDirs(tree)?.commonDir ?? null; // throws on a broken .git file
```

**"Is this a linked worktree, and where is its main checkout?"** With the
caller's own file access, such as a memoized context:

```ts
const dirs = resolveGitDirs(root, {
  invalid: "null",
  fs: {
    readText: (p) => {
      const r = ctx.readText(p);
      return r.status === "parsed" ? r.text : null;
    },
    isDirectory: (p) => ctx.isDirectory(p),
    exists: (p) => ctx.exists(p),
    realpath: (p) => ctx.realpath(p),
  },
});
const main = dirs?.commonDirSource === "commondir" ? dirs.mainCheckout : null;
```

## Errors

A missing file is an answer: no `.git` gives `null`, a missing `commondir`
means the git directory is its own common directory, and a missing record
is `gitDirExists: false`. Any other read error, such as a permission error,
throws, because a git directory that cannot be read is not one that is gone.
That holds for `realpath` too: a back-link that is a symbolic-link loop
(`ELOOP`) throws, rather than making `backLinkMatches` false. A custom `fs`
keeps that rule by returning `null` (or `false`) only for a missing path
(`ENOENT`, `ENOTDIR`).

## When git can run

`Git#gitDir()` and `Git#gitCommonDir()` ask git, and so also honour
`GIT_DIR`, `GIT_COMMON_DIR` and `core.worktree`, which a file reader cannot
see. `Git#gitPath(name)` says where git keeps one file, per worktree or
shared.
