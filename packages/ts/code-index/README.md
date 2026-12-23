# @osdlc/code-index

One repository at one revision in one SQLite file, and the questions an agent asks of it
while coding: what a module imports and who imports it, where text appears, where a symbol
is defined, who calls it and what it calls.

## Install

```sh
npm install @osdlc/code-index
```

Node 22.5 or later, for `node:sqlite`. `@osdlc/dossier` is the command line over it.

## Usage

| Extractor | Languages | Gives |
| --- | --- | --- |
| files | every language `@osdlc/code-classify` names, source and tests | documents, full-text search |
| imports-ts | TypeScript, JavaScript, Vue, Svelte, Astro | imports resolved to a file or a package |
| scip | any SCIP indexer's output (scip-typescript, rust-analyzer, scip-python, scip-java) | symbols, occurrences, calls |

Imports resolve as the project's compiler would: the nearest `tsconfig.json` (paths,
workspace packages through `node_modules` links), Nuxt aliases when `.nuxt/` is absent,
bundler queries (`?raw`) stripped, framework modules (`astro:content`, `#app`) marked
`virtual`.

```ts
import { indexRepo, CodeIndex } from '@osdlc/code-index'

await indexRepo('/src/repo', { out: 'repo@abc123.sqlite', repo: 'github.com/o/repo', revision: 'abc123' })
const q = CodeIndex.open(['repo@abc123.sqlite', 'other@def456.sqlite'])
q.importers({ package: 'zod' })
q.callers('scip-typescript npm @o/lib 1.0.0 src/`a.ts`/run().')
```

Several indexes answer as one. A symbol is matched across them by package manager, package
name and descriptor, leaving the version out; each hit reports the version it saw.

The library has no built-in location for an index and no list of repositories: `indexRepo`
writes where `out` says, and `CodeIndex.open` reads the files you give it. `indexFileName(repo,
revision)` makes the conventional `<repo>@<revision>.sqlite` name. To have `indexRepo` run the SCIP indexer for you, pass `scipTypescript: { outDir }`. Its `command`
option is the indexer's command line, which defaults to
`npx --yes @sourcegraph/scip-typescript@0.6.0`. Index files you already have go in `scip`.

## Stability

Every export is `@experimental` until 1.0. A minor release before 1.0 can change or remove any of
them, and the CHANGELOG says which. The list is checked against the `@experimental` tags in the source by a test.

The experimental exports:

- `CallHit`
- `CallRollupRow`
- `CodeIndex`
- `DocumentRow`
- `IMPORT_KINDS`
- `IMPORT_RESOLUTIONS`
- `ImportHit`
- `ImportResolver`
- `ImportRow`
- `IndexMeta`
- `IndexRepoOptions`
- `IndexRepoResult`
- `IndexWriter`
- `Location`
- `OccurrenceRow`
- `SCHEMA_SQL`
- `SCHEMA_VERSION`
- `ScipRun`
- `ScipRunOptions`
- `SearchHit`
- `SymbolHit`
- `SymbolRow`
- `TS_LANGUAGES`
- `createIndex`
- `findImports`
- `importsOf`
- `indexFileName`
- `indexRepo`
- `loadScip`
- `openIndexFile`
- `packageOfSpecifier`
- `parseSymbol`
- `readScip`
- `repoOfIndexFile`
- `runScipTypescript`
- `scriptsOf`
- `typescriptProjects`

## Licence

`MIT OR Apache-2.0`. See [LICENSE-MIT](./LICENSE-MIT) and [LICENSE-APACHE](./LICENSE-APACHE).
