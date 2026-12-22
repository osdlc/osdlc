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

Three cases are recorded, one for the walk and two for link resolution:

- **Walk.** The crate's default walk lists files under `node_modules`. The
  TypeScript package never reads them.
- **Link resolution.** A folder-qualified target with no file in that folder
  stays unresolved in TypeScript. The crate resolves it to a same-name note in
  another folder. A relative target that climbs out of the corpus is
  unresolved in TypeScript. The crate resolves it to the file that the name
  matches.

Differences that this suite does not cover yet:

- The TypeScript walk ignores Obsidian's excluded-files setting, and the crate
  applies it in its content-note walk.
- The TypeScript package follows a symbolic link out of the root, and the crate
  can refuse it.
- The crate keeps the model current as files change. TypeScript scans once.

The versions differ too (TypeScript 0.3, Rust 0.7). `config.json` lists the
family in `catchingUp` until they level.
