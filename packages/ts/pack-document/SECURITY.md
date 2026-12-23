# Security policy

## Reporting a vulnerability

Report a vulnerability in private. Do not open a public issue.

Use GitHub private vulnerability reporting on the repository. Open the
[Security tab](https://github.com/osdlc/osdlc/security) and choose "Report a vulnerability".

Include the version, a short description and the steps to reproduce.

## Trust

The package holds data and a validator. It reads no files and runs no code from your input at
runtime. Note two points:

- The `pattern` values in the pack are regular expressions. The validator and the JSON Schema files
  run them on your data. The patterns in this pack are short and anchored. A pattern that you add
  with `augment` is yours to check.
- `validate` checks the shape of a value. It does not check that a node a reference names exists.

## Supported versions

Only the latest release gets security fixes. While the version is 0.x, that is the latest minor
release. Upgrade to it.

## What to expect

This is a small project. We aim to reply within a week. We tell you if we accept the report, and we
keep you updated until a fix is released. We credit you in the release notes if you want that.
