# Security policy

## Reporting a vulnerability

Report vulnerabilities in private. Do not open a public issue.

Use GitHub private vulnerability reporting on the repository. Open the
[Security tab](https://github.com/osdlc/osdlc/security) and choose "Report a vulnerability".

Include the version, a short description, and the steps to reproduce.

## What the library reads and writes

`indexRepo` reads files from the folder you give it, git's tracked files or a walk of the folder,
and stores their text in the SQLite file named by `out`. Its directory walk does not follow
symbolic links. It runs `git` in the folder. With `scipTypescript`, it also runs the indexer command, by
default `npx --yes @sourcegraph/scip-typescript@0.6.0`, which downloads and runs a package and
runs the project's TypeScript tooling. Use it only on repositories you trust.

An index file holds the source text of the repository. Treat it as you treat the repository.

## Supported versions

Only the latest release gets security fixes. While the version is 0.x, that is the latest minor
release.

## What to expect

This is a small project. We aim to reply within a week. We tell you whether we accept the report.
We credit you in the release notes if you want that.
