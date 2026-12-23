---
"@osdlc/code-stats": minor
---

Files on documentation paths count as docs, and a count can be rolled up by package.

- **Breaking: documentation paths.** A file on a path GitHub linguist's `documentation.yml` lists is in the `docs` group: anything under `docs/`, `examples/`, `demo/`, `samples/` or `man/` at the repository's root, and files such as `LICENSE`. An HTML page or a script there was `source`, `tests` or `other`, so those groups get smaller, in `count` and in `diff`, `describe` and `prep`. A change to such a file is in the `docs` change category, and its public API delta and complexity are not measured. `prep` and the risk list of `describe` still take a test there, such as `examples/a.test.ts`, for a test. The totals by kind do not change. A name such as `README` does not make code docs: `readme.test.ts` is still a test. `-linguist-documentation` in `.gitattributes` turns the rule off for a path, and `DEFAULT_RULES.docs` lists the globs.
- `countByOwner(report, directories)` sums a detailed count for each directory: `own` for the files whose deepest directory it is, and `total` for everything under it, each with the report's `files`, `lines`, `kinds`, `languages` and `groups`.
- `countDirectory` on a directory below the repository's root applies the built-in group rules to paths from that root, so a file has the same group whichever directory is counted.
