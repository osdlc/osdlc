# Security policy

## Reporting a vulnerability

Report a vulnerability in private. Do not open a public issue.

Use GitHub private vulnerability reporting on the repository. Open the
[Security tab](https://github.com/osdlc/osdlc/security) and choose "Report a vulnerability".

Include the version, a short description and the steps to reproduce.

## Trust

The package holds types, a registry read from JSON and one hash function. It reads no files and
runs no code from your input. `shardKey` is a 64-bit hash that is not cryptographic. Do not use it
where an attacker can choose ids. A writer that meets two ids with one key must fail.

## Supported versions

Only the latest release gets security fixes. While the version is 0.x, that is the latest minor
release. Upgrade to it.

## What to expect

This is a small project. We aim to reply within a week. We tell you if we accept the report, and we
keep you updated until a fix is released. We credit you in the release notes if you want that.
