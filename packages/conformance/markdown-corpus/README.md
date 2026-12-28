# markdown-corpus

A model of a folder of Markdown notes: which files it holds, what a link
resolves to, and which notes link back. A corpus can be an Obsidian vault.

| Implementation | Language | Directory |
|---|---|---|
| `@osdlc/markdown-corpus` (reference) | TypeScript | `packages/ts/markdown-corpus` |
| `markdown-corpus` | Rust | `packages/rust/markdown-corpus` |

`suite.json` holds the cases. Each section's `description` says what a case
gives and takes. A case builds a small corpus from `input.files`, then asks one
question of it. Write a new case's `input` by hand, then run

```sh
pnpm --filter @osdlc/markdown-corpus conformance:write
```

to write its `expect`. Never write that by hand.

## Known differences

The two implementations do not agree yet. Each case where they differ has a
`skip.rust` that gives the reason. The crate does not run that case. A later
release of one side removes the difference and the `skip` with it.

These cases are recorded:

- **Walk.** The crate's default walk lists files under `node_modules`. The
  TypeScript package never reads them.
- **Link resolution.**
  - A folder-qualified target with no file in that folder stays unresolved in
    TypeScript. The crate resolves it to a same-name file in another folder.
  - A relative target with no file at its path, or that climbs out of the
    corpus, is unresolved in TypeScript. The crate resolves it to a file that
    the name matches.
  - When several notes have the name, TypeScript takes the shortest path. The
    crate first prefers a file in the linking note's folder.
  - A target with no extension means a note before a file with no extension in
    TypeScript, and a target with an extension means the file of that name
    before a note that adds `.md` to it. The crate takes the shorter path.
  - The crate decodes percent escapes in a target. TypeScript reads them as
    written.
  - TypeScript ignores a leading `/` in a target. The crate finds no file for a
    plain name with one, such as `/Plan`.
  - A target that ends in `.md` never means a file with no extension in
    TypeScript. The crate drops the `.md` and finds the file.
- **Backlinks.** The crate counts a relative Markdown link (`[x](b.md)`). The
  TypeScript package reads wikilinks and embeds only.

Differences that this suite does not cover yet:

- The TypeScript walk ignores Obsidian's excluded-files setting, and the crate
  applies it in its content-note walk.
- The TypeScript package follows a symbolic link out of the root and into a
  folder. The crate lists only one that leads to a file inside.
- The crate trims a target and folds `//` in it. TypeScript does not.
- The crate keeps the model current as files change. TypeScript scans once.

The versions differ too (TypeScript 0.3, Rust 0.8). `config.json` lists the
family in `catchingUp` until they level.
