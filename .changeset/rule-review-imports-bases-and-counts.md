---
'@osdlc/rule-review': patch
---

Fixes, and corrections to the README, the guide and the help text.

- An `@path` in a code span or a fenced code block of a `CLAUDE.md` or `AGENTS.md` is no longer imported, as in Claude Code. The file it named was added to the prompt as rules.
- With `maxImportDepth` 3 or more, files that import each other through a sibling `CLAUDE.md` or `AGENTS.md` are inlined. They were left out, and their rules with them.
- `--base <branch>` compares with the branch when a tag has the same name. It compared with the tag, which could leave the changeset empty. When `--base main` means `origin/main`, a tag or a local branch with that whole name does not take its place either. `resolveBase` returns the full ref for such a branch, and `defaultBase` no longer takes a tag named `main` for the branch.
- A file replaced by a symlink counts as changed for `rule-review checks`, `stagedFiles`, and `changedFiles` with `existingOnly`. It was left out, so no check ran on it.
- `rule-review checks --all` leaves out a tracked file that is not on disk, which a script could not read.
- `rule-review checks --staged` before the first commit sets `CHECK_BASE` to the empty tree. It was `HEAD`, which does not resolve yet.
- `readCheckFolder` returns absolute paths for a relative folder, as documented, so `runChecks` finds the scripts when the project root is not the working directory. It reads the whole leading comment block of a script. A header past the first 4096 bytes was ignored, or cut short.
- The report counts the files whose judgement ran (`1 of 3 changed files`) instead of every changed file, and says when `--exclude` dropped every file that a rule file governs.
- A judgement that failed keeps the cost and the token count the engine reported.
- Spaces at the end of a diff's last line reach the judge.
