# Security policy

## Reporting a vulnerability

Report vulnerabilities in private. Do not open a public issue.

Use GitHub private vulnerability reporting on the repository. Open the
[Security tab](https://github.com/osdlc/osdlc/security) and choose "Report a vulnerability".

Include the version, a short description, and the steps to reproduce.

## What the library reads

`readLinguistAttributes` runs `git check-attr` in the folder you give it, so git reads that
folder's `.gitattributes` files and your global one. `scanFile` and `fileRole` read only the path
and text you pass in. Use `readLinguistAttributes` only on checkouts you trust.

## Supported versions

Only the latest release gets security fixes. While the version is 0.x, that is the latest minor
release.

## What to expect

This is a small project. We aim to reply within a week. We tell you whether we accept the report.
We credit you in the release notes if you want that.
