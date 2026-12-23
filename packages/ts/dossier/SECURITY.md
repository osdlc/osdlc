# Security policy

## Reporting a vulnerability

Report vulnerabilities in private. Do not open a public issue.

Use GitHub private vulnerability reporting on the repository. Open the
[Security tab](https://github.com/osdlc/osdlc/security) and choose "Report a vulnerability".

Include the version, a short description, and the steps to reproduce.

## What the command reads and writes

`dossier index` reads the repository it is given and writes an index file, which holds the
repository's source text, into the index directory. Treat that directory as you treat the
repository.

`dossier serve-api` listens on the local machine, and `dossier mcp` serves over stdio. Both answer
from the indexes without a login. Do not expose the HTTP port beyond the machine.

## Supported versions

Only the latest release gets security fixes. While the version is 0.x, that is the latest minor
release.

## What to expect

This is a small project. We aim to reply within a week. We tell you whether we accept the report.
We credit you in the release notes if you want that.
