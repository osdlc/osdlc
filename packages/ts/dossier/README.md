# @osdlc/dossier

Ask a repository about its code before you grep it: what a module imports and who imports it,
where text appears, where a symbol is defined, who calls it and what it calls. One command tree
over [`@osdlc/code-index`](https://github.com/osdlc/osdlc/tree/main/packages/ts/code-index) indexes, served as a CLI, over MCP (`dossier mcp`) and
over local HTTP (`dossier serve-api`).

## Install

```sh
npm install @osdlc/dossier
```

Node 22.5 or later, for `node:sqlite`.

## Usage

```sh
dossier index                    # index the repository in the working directory
dossier repos                    # the indexed repositories
dossier brief src/a.ts           # what a module imports and who imports it
dossier imports src/a.ts
dossier importers zod            # who imports a package, or a module path
dossier search marker            # where text appears
dossier symbol run               # where a symbol is defined (needs --scip at index time)
dossier callers run
dossier index --scip index.scip  # also load a SCIP index for symbols, references and calls
```

Every command takes `--json`. `dossier schema` prints the command tree. `dossier mcp` serves the
same commands as MCP tools over stdio, and `dossier serve-api` over HTTP on the local machine.

One index file is written for each repository at each revision, as
`<repo>@<revision>.sqlite`. Every query reads the newest file of each repository in the index
directory, so a question about a package another repository defines is answered from that
repository's index too.

### Where the indexes are

The index directory is, in order:

1. `--index-dir <dir>`;
2. `$DOSSIER_INDEX_DIR`;
3. the nearest `.dossier/` directory above the working directory;
4. `.dossier/` in the working directory, which `dossier index` creates.

A project that keeps its indexes somewhere else sets `DOSSIER_INDEX_DIR`, or passes `--index-dir`.
No other location is searched, and no list of repositories is built in: index each repository
into the same directory and they answer together.

Without `--repo`, a repository's identity is its `origin` remote (`github.com/owner/name`),
else its directory name.

### From code

The command tree is the package's one export, `app`, a `@osdlc/cli-tool` app. Run it in a test with
`runApp` from `@osdlc/cli-tool/testing`, or call a command in process with `app.call`.

## Stability

Every export is `@experimental` until 1.0. A minor release before 1.0 can change or remove any of
them, and the CHANGELOG says which. The command tree and its output shapes can change in a minor release.

The experimental exports:

- `app`

## Licence

`MIT OR Apache-2.0`. See [LICENSE-MIT](./LICENSE-MIT) and [LICENSE-APACHE](./LICENSE-APACHE).
