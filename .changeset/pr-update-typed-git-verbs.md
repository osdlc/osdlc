---
"@osdlc/pr-update": patch
---

Every git command pr-update runs now goes through a typed `@osdlc/typed-git` call: the preflight's remote read, a new clone's credential helper and first fetch, the foreground `git maintenance run`, the submodule sync and the `submodule.*` config it saves and puts back, and the rerere check's `hash-object`. What they run and report is unchanged. A `submodule.*` URL that holds a newline is now saved and restored whole. A remote whose name starts with `-` is refused in preflight with its own message, with or without `--repo`.

Which git directory owns a run worktree or a kept tree is read with `resolveGitDirs`. A record that cannot be read, its back-pointer included (a symbolic-link loop, a permission error), still fails rather than reading as no owner, so the tree is handled only under its clone's lock. A tree whose `.git` file names a whole repository, as a submodule's does, now counts as that repository's, not as the folder two above it; a `.git` that is a symbolic link is followed, as git follows it.
