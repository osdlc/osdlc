# Security policy

## Reporting a vulnerability

Report vulnerabilities in private. Do not open a public issue.

Use GitHub private vulnerability reporting on the repository. Open the
[Security tab](https://github.com/osdlc/osdlc/security) and choose "Report a vulnerability".

Include the version, a short description, and the steps to reproduce.

## What the package reads

The package and the command read the vault folder and the `.base` files that you give them. Use
them only on folders and files you trust.

- The scan comes from `@osdlc/markdown-corpus`. It follows symbolic links, also out of the folder,
  and reads each file whole. See its SECURITY.md.
- An expression runs in a small interpreter. It cannot read files or reach the network. Its
  `repeat` method has a size cap. An expression can still be slow on a large vault.
- A regular expression in a base or a filter runs with JavaScript's backtracking matcher. A pattern
  such as `/^(a+)+$/` can take unbounded time, and the package has no guard against that. Evaluate
  bases or expressions from a party you do not trust only in a worker that you can stop.

## Supported versions

Only the latest release gets security fixes. While the version is 0.x, that is the latest minor
release.

## What to expect

This is a small project. We aim to reply within a week. We tell you whether we accept the report.
We credit you in the release notes if you want that.
